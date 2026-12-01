import "server-only";
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { getStore } from "@netlify/blobs";
import { del } from "@vercel/blob";

// Images uploaded in the admin go to one of three places:
//   netlify – Netlify Blobs, store "images", key <kind>/<name> (when IMAGE_STORAGE=netlify; the live site)
//   blob    – Vercel Blob (when BLOB_READ_WRITE_TOKEN is set; for hosting on Vercel)
//   local   – files on the server's own disk, under UPLOAD_DIR (the live site on Hostinger, and local work)
// The database stores a Vercel Blob URL or a bare filename. lib/routes.ts turns a filename into /uploads/<kind>/<name>,
// which is a static file for PHP-era images, and app/uploads/[kind]/[name] for everything uploaded here.

export type ImageKind = "products" | "categories";
export type UploadMode = "blob" | "local" | "netlify" | null;

/** Serverless hosts (Vercel, Netlify on AWS Lambda) don't keep files written at runtime, so local uploads are off there. */
const serverless = () => !!(process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);

export function uploadMode(): UploadMode {
  if (process.env.IMAGE_STORAGE === "netlify") return "netlify";
  if (process.env.BLOB_READ_WRITE_TOKEN) return "blob";
  return serverless() ? null : "local";
}

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/**
 * Where "local" uploads are written. A deploy replaces the app's folder, so in production they go to a folder in the
 * account's home directory instead (UPLOAD_ROOT overrides it). In development they stay in public/uploads.
 */
export const UPLOAD_DIR =
  process.env.UPLOAD_ROOT ||
  (process.env.NODE_ENV === "production" ? path.join(homedir(), "slicedot-uploads") : path.join(process.cwd(), "public", "uploads"));
const PREFIX: Record<ImageKind, string> = { products: "product", categories: "category" };
/** Files this admin wrote and may delete. Files from the PHP site have a different pattern, so they are never removed. */
const LOCAL_NAME_RE = /^(product|category)_\d{9,11}_[a-f0-9]{12}\.(jpg|png|webp|gif)$/;

const isBlobUrl = (v: string) => /^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i.test(v);

/** Image type from the file's first bytes (the browser's MIME type and extension are not trusted). */
export function sniffImage(buf: Buffer): "jpg" | "png" | "webp" | "gif" | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.toString("ascii", 0, 6) === "GIF87a" || buf.toString("ascii", 0, 6) === "GIF89a") return "gif";
  return null;
}

const CONTENT_TYPE: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
const newName = (kind: ImageKind, ext: string) => `${PREFIX[kind]}_${Math.floor(Date.now() / 1000)}_${randomBytes(6).toString("hex")}.${ext}`;

/** Filenames this admin writes; anything else (PHP-era files, odd input) is never read from or deleted in a store. */
export const isUploadName = (kind: ImageKind, name: string) => LOCAL_NAME_RE.test(name) && name.startsWith(`${PREFIX[kind]}_`);

// Default (eventual) consistency: strong-consistency reads hang inside the Next.js server function on Netlify.
// Nothing depends on reading a blob right after writing it (see isOwnUpload), and a missing image isn't cached.
export const imageStore = () => getStore("images");

/** Saves an uploaded image to Netlify Blobs and returns the filename the database stores. */
export async function saveNetlifyImage(kind: ImageKind, buf: Buffer, ext: string) {
  const name = newName(kind, ext);
  const type = CONTENT_TYPE[ext];
  await imageStore().set(`${kind}/${name}`, new Blob([new Uint8Array(buf)], { type }), { metadata: { contentType: type } });
  return name;
}

export async function saveLocalImage(kind: ImageKind, buf: Buffer, ext: string) {
  const name = newName(kind, ext);
  const dir = path.join(UPLOAD_DIR, kind);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), buf, { flag: "wx" });
  return name;
}

/** An image saved by saveLocalImage, or null if there is none by that name. */
export async function readLocalImage(kind: ImageKind, name: string) {
  if (!isUploadName(kind, name)) return null; // also rules out any path outside the folder
  try {
    return { data: new Uint8Array(await readFile(path.join(UPLOAD_DIR, kind, name))), contentType: CONTENT_TYPE[name.slice(name.lastIndexOf(".") + 1)] };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Whether a value posted by a form is an image the admin really uploaded just now, or one already on this record. */
export async function isOwnUpload(kind: ImageKind, value: string, existing: (string | null)[] = []) {
  if (existing.includes(value)) return true;
  if (isBlobUrl(value)) return new URL(value).pathname.startsWith(`/${kind}/`);
  if (!isUploadName(kind, value)) return false;
  // The server picked this name when it stored the upload; an eventual read could miss a blob written a moment ago.
  if (uploadMode() === "netlify") return true;
  return access(path.join(UPLOAD_DIR, kind, value)).then(() => true, () => false);
}

/** Best-effort delete of an image this admin uploaded. Anything else is left alone. */
export async function deleteImage(kind: ImageKind, value: string | null) {
  if (!value) return;
  try {
    if (isBlobUrl(value)) {
      if (process.env.BLOB_READ_WRITE_TOKEN) await del(value);
    } else if (uploadMode() === "netlify") {
      if (isUploadName(kind, value)) await imageStore().delete(`${kind}/${value}`);
    } else if (LOCAL_NAME_RE.test(value) && !serverless()) {
      await unlink(path.join(UPLOAD_DIR, kind, value));
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error("[deleteImage]", err);
  }
}
