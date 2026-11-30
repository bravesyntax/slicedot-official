import { createHash, timingSafeEqual } from "node:crypto";

// proxy.ts reads redirect rules through /api/internal/redirects instead of opening its own database connection,
// because some hosts (Netlify) run the proxy at the edge, where Postgres can't be reached. This key, derived from
// SESSION_SECRET, keeps that route closed to everyone but the proxy.
export const PROXY_KEY_HEADER = "x-proxy-key";

export function proxyKey() {
  const secret = process.env.SESSION_SECRET;
  return secret ? createHash("sha256").update(`proxy:${secret}`).digest("hex") : null;
}

export function isProxyRequest(given: string | null) {
  const key = proxyKey();
  if (!key || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}
