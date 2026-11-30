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
  // Metadata first: it answers at once for a missing key, while a full read of a missing key hangs on Netlify.
  const store = imageStore();
  const key = `${kind}/${name}`;
  const meta = await store.getMetadata(key);
  const data = meta ? await store.get(key, { type: "arrayBuffer" }) : null;
  if (!meta || !data) return new Response("Not found.", { status: 404, headers: { "Cache-Control": "no-store" } });
  const contentType = typeof meta.metadata.contentType === "string" ? meta.metadata.contentType : "application/octet-stream";
  return new Response(data, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
