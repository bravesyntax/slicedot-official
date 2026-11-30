import { NextResponse, type NextRequest } from "next/server";
import { rows, sql } from "@/lib/db";
import { PROXY_KEY_HEADER, isProxyRequest } from "@/lib/proxy-key";
import type { RedirectRule } from "@/lib/redirects";

// Used by proxy.ts: GET lists the active redirect rules, POST { id } counts a hit on one.
// The rules are public anyway (anyone can open an old URL and see where it goes), so GET needs no key and the CDN keeps
// it for a minute. The proxy then gets an answer from the nearest cache instead of waiting on a cold function and a
// database round trip, which timed out on Netlify. Counting hits changes data, so POST still needs the proxy key.
const NO_STORE = { "Cache-Control": "no-store" };
const CDN_CACHED = {
  "Cache-Control": "public, max-age=0, must-revalidate",
  "CDN-Cache-Control": "public, s-maxage=60, stale-while-revalidate=600",
  "Netlify-CDN-Cache-Control": "public, durable, s-maxage=60, stale-while-revalidate=600",
  "X-Robots-Tag": "noindex",
};

export async function GET() {
  const rules = await rows<RedirectRule>(sql`SELECT id, old_url, new_url, redirect_type FROM seo_redirects WHERE status = 'active'`);
  return NextResponse.json(rules, { headers: CDN_CACHED });
}

export async function POST(request: NextRequest) {
  if (!isProxyRequest(request.headers.get(PROXY_KEY_HEADER))) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const { id } = (await request.json().catch(() => ({}))) as { id?: unknown };
  if (!Number.isInteger(id)) return NextResponse.json({ error: "Bad id." }, { status: 400 });
  await sql`UPDATE seo_redirects SET hits = COALESCE(hits, 0) + 1, last_hit_at = LOCALTIMESTAMP WHERE id = ${id as number}`;
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}
