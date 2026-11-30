import { imageStore, isUploadName, uploadMode, type ImageKind } from "@/lib/admin/images";

// Serves admin uploads kept in Netlify Blobs at the same /uploads/<kind>/<name> URL a local file would have.
// Files in public/uploads (PHP-era images) are static and are served before this route is reached.
// Filenames are unique and never reused, so a found image is cached for a year; a missing one is not cached at all,
// because it may just not have reached this region yet.
export async function GET(_request: Request, { params }: { params: Promise<{ kind: string; name: string }> }) {
  const { kind, name } = await params;
  if ((kind !== "products" && kind !== "categories") || !isUploadName(kind as ImageKind, name) || uploadMode() !== "netlify") {
    return new Response("Not found.", { status: 404 });
  }
  const entry = await imageStore().getWithMetadata(`${kind}/${name}`, { type: "arrayBuffer" });
  if (!entry) return new Response("Not found.", { status: 404, headers: { "Cache-Control": "no-store" } });
  const contentType = typeof entry.metadata.contentType === "string" ? entry.metadata.contentType : "application/octet-stream";
  return new Response(entry.data, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
