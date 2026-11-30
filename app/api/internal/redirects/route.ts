import { NextResponse, type NextRequest } from "next/server";
import { rows, sql } from "@/lib/db";
import { PROXY_KEY_HEADER, isProxyRequest } from "@/lib/proxy-key";
import type { RedirectRule } from "@/lib/redirects";

// Used only by proxy.ts: GET lists the active redirect rules, POST { id } counts a hit on one.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  if (!isProxyRequest(request.headers.get(PROXY_KEY_HEADER))) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const rules = await rows<RedirectRule>(sql`SELECT id, old_url, new_url, redirect_type FROM seo_redirects WHERE status = 'active'`);
  return NextResponse.json(rules, { headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  if (!isProxyRequest(request.headers.get(PROXY_KEY_HEADER))) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const { id } = (await request.json().catch(() => ({}))) as { id?: unknown };
  if (!Number.isInteger(id)) return NextResponse.json({ error: "Bad id." }, { status: 400 });
  await sql`UPDATE seo_redirects SET hits = COALESCE(hits, 0) + 1, last_hit_at = LOCALTIMESTAMP WHERE id = ${id as number}`;
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}
