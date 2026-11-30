import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { PROXY_KEY_HEADER, proxyKey } from "@/lib/proxy-key";
import { SITE_URL } from "@/lib/config";
import { matchRedirect, type RedirectRule } from "@/lib/redirects";

// Maintenance mode. A production deploy shows the maintenance page unless MAINTENANCE_MODE is "off", so a missing
// setting can never open the store by accident. The owner gets in once with /?preview=<MAINTENANCE_BYPASS_TOKEN>.
const PREVIEW_COOKIE = "sd_preview";
const ALWAYS_OPEN = /^\/(maintenance|robots\.txt|google[0-9a-f]+\.html|api\/internal\/redirects)$/;

const maintenanceOn = () => process.env.NODE_ENV === "production" && process.env.MAINTENANCE_MODE !== "off";

const fingerprint = (token: string) => createHash("sha256").update(`preview:${token}`).digest("hex");

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function maintenanceGate(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  if (ALWAYS_OPEN.test(pathname)) return null;

  const token = process.env.MAINTENANCE_BYPASS_TOKEN;
  if (token && token.length >= 24) {
    const given = searchParams.get("preview");
    if (given && same(given, token)) {
      const clean = new URL(request.nextUrl);
      clean.searchParams.delete("preview");
      const response = NextResponse.redirect(clean);
      response.cookies.set(PREVIEW_COOKIE, fingerprint(token), { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 7 * 24 * 60 * 60 });
      return response;
    }
    const cookie = request.cookies.get(PREVIEW_COOKIE)?.value;
    if (cookie && same(cookie, fingerprint(token))) return null;
  }

  const headers = { "Retry-After": "86400", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "The store is under maintenance." }, { status: 503, headers });
  return NextResponse.rewrite(new URL("/maintenance", request.url), { status: 503, headers });
}

// Redirects from the seo_redirects table (edited in the admin from step 8). Rules change rarely, so they're kept in
// memory for a minute instead of looking them up on every request. They come from /api/internal/redirects, not the
// database, because some hosts run this proxy at the edge, where Postgres can't be reached. A lookup problem must
// never take the store down, so it gives up after a few seconds and the request goes through. The route is cached
// at the CDN for a minute, so a lookup is normally answered from the nearest cache.
const TTL_MS = 60 * 1000;
const LOOKUP_TIMEOUT_MS = 5000;
const RULES_PATH = "/api/internal/redirects";
let cache: { rules: RedirectRule[]; expires: number } | null = null;

// Locally the request's own origin works. On a host behind a proxy (Hostinger's LiteSpeed) the origin the app sees
// can't be fetched, so it goes through the public site URL; on Netlify that is the same site.
const isLocalHost = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(host) || host.toLowerCase().endsWith(".localhost");

function internal(request: NextRequest, init: RequestInit = {}) {
  const key = proxyKey();
  if (!key) return null;
  const origin = isLocalHost(request.nextUrl.hostname) ? request.nextUrl.origin : SITE_URL;
  return fetch(new URL(RULES_PATH, origin), {
    ...init,
    headers: { ...init.headers, [PROXY_KEY_HEADER]: key },
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  });
}

async function loadRules(request: NextRequest): Promise<RedirectRule[]> {
  if (cache && cache.expires > Date.now()) return cache.rules;
  try {
    const res = await internal(request);
    if (!res?.ok) throw new Error(`status ${res?.status ?? "no SESSION_SECRET"}`);
    const rules = (await res.json()) as RedirectRule[];
    cache = { rules, expires: Date.now() + TTL_MS };
    return rules;
  } catch (err) {
    console.error("[proxy] redirect lookup failed", err);
    // Keep serving the last good rules, and don't retry on every request while the lookup is failing.
    cache = { rules: cache?.rules ?? [], expires: Date.now() + TTL_MS };
    return cache.rules;
  }
}

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  if (maintenanceOn()) {
    const gate = maintenanceGate(request);
    if (gate) return gate;
  }
  if (/^\/(api|admin)(\/|$)/.test(request.nextUrl.pathname)) return NextResponse.next();

  const hit = matchRedirect(await loadRules(request), request.nextUrl.pathname);
  if (!hit) return NextResponse.next();
  event.waitUntil(
    Promise.resolve(internal(request, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: hit.rule.id }) }))
      .then(() => undefined)
      .catch((err) => console.error("[proxy] redirect hit", err)),
  );
  if (hit.status === 410) return new NextResponse("This page has been removed.", { status: 410, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return NextResponse.redirect(new URL(hit.location, request.url), hit.status);
}

export const config = { matcher: ["/((?!_next/|uploads/|assets/|favicon.ico).*)"] };
