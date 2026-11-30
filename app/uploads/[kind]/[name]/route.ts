import { imageStore, isUploadName, uploadMode, type ImageKind } from "@/lib/admin/images";

// Serves admin uploads kept in Netlify Blobs at the same /uploads/<kind>/<name> URL a local file would have.
// Files in public/uploads (PHP-era images) are static and are served before this route is reached.
// Filenames are unique and never reused, so responses are cached for a year.
export async function GET(_request: Request, { params }: { params: Promise<{ kind: string; name: string }> }) {
  const { kind, name } = await params;
  if ((kind !== "products" && kind !== "categories") || !isUploadName(kind as ImageKind, name) || uploadMode() !== "netlify") {
    return new Response("Not found.", { status: 404 });
  }
  const t0 = Date.now();
  console.log("[uploads] read start", `${kind}/${name}`, "ctx", !!process.env.NETLIFY_BLOBS_CONTEXT, typeof (globalThis as { netlifyBlobsContext?: unknown }).netlifyBlobsContext);
  const { getStore } = await import("@netlify/blobs");
  const ev = await Promise.race([
    getStore("images").getMetadata(`${kind}/${name}`).then((m) => (m ? "found" : "missing")),
    new Promise<string>((r) => setTimeout(() => r("timeout"), 5000)),
  ]).catch((e: unknown) => `error ${e instanceof Error ? e.message : e}`);
  console.log("[uploads] eventual metadata:", ev, Date.now() - t0, "ms");
  const entry = await Promise.race([
    imageStore().getWithMetadata(`${kind}/${name}`, { type: "arrayBuffer" }),
    new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 8000)),
  ]).catch((err: unknown) => {
    console.error("[uploads] read failed", err);
    return "error" as const;
  });
  console.log("[uploads] read done", typeof entry === "string" ? entry : entry ? "found" : "missing", Date.now() - t0, "ms");
  if (entry === "timeout" || entry === "error") return new Response(`Image store ${entry}. eventual=${ev}`, { status: 503 });
  if (!entry) return new Response("Not found.", { status: 404, headers: { "Cache-Control": "public, max-age=60" } });
  const contentType = typeof entry.metadata.contentType === "string" ? entry.metadata.contentType : "application/octet-stream";
  return new Response(entry.data, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
