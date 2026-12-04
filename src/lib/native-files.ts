import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { ensureBucket, storageBucket } from "@/lib/blob-store";
import { isSafeKey, nativeFileUrl } from "@/lib/native-file-url";

export { isSafeKey, nativeFileKey } from "@/lib/native-file-url";

/**
 * Files that belong to native galleries — pictures and attachments a Notion gallery would
 * keep in Notion. A private Supabase Storage bucket of their own: the "covers" bucket is a
 * cache that is pruned to a budget, and these are the only copy.
 *
 * A stored file is addressed as `/api/files/<galleryId>/<name>`. That link sits in the item's
 * value like any external file link, reaches the bytes through a route that checks the
 * gallery is the reader's, and is read straight from the bucket on the server.
 */

const BUCKET = "files";

/** What a single file may weigh before it is refused (the server-action body limit is 21 MB). */
export const MAX_NATIVE_FILE_BYTES = 20 * 1024 * 1024;

/**
 * Pictures are kept at Full HD at most — 1920×1080 lying down, 1080×1920 standing up — as
 * WebP. A phone photo is 3–5 MB as it comes and a few hundred KB after this, which is what
 * keeps a gallery inside the free plan's 1 GB.
 */
const MAX_LONG_EDGE = 1920;
const MAX_SHORT_EDGE = 1080;
const WEBP_QUALITY = 82;

const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
};
const TYPE_BY_EXTENSION: Record<string, string> = Object.fromEntries(
  Object.entries(EXTENSION_BY_TYPE).map(([type, extension]) => [extension, type]),
);

export class NativeFileError extends Error {}

/** Full HD at most, as WebP. Animated GIFs and SVGs are kept as they are. */
async function compressImage(bytes: Buffer, contentType: string): Promise<{ bytes: Buffer; contentType: string }> {
  if (contentType === "image/svg+xml") return { bytes, contentType };
  const meta = await sharp(bytes).metadata();
  if (contentType === "image/gif" && (meta.pages ?? 1) > 1) return { bytes, contentType };
  const width = meta.autoOrient?.width ?? meta.width ?? 0;
  const height = meta.autoOrient?.height ?? meta.height ?? 0;
  const landscape = width >= height;
  const out = await sharp(bytes)
    .rotate()
    .resize({
      width: landscape ? MAX_LONG_EDGE : MAX_SHORT_EDGE,
      height: landscape ? MAX_SHORT_EDGE : MAX_LONG_EDGE,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: WEBP_QUALITY })
    .toBuffer();
  return { bytes: out, contentType: "image/webp" };
}

/**
 * Keeps one file for a gallery and returns the link to put in a value. Images are shrunk
 * to Full HD first; anything else is stored as it came.
 */
export async function storeNativeFile(
  galleryId: string,
  input: { bytes: Buffer; contentType: string; name?: string },
): Promise<{ url: string; name: string }> {
  const store = storageBucket(BUCKET);
  if (!store) throw new NativeFileError("Chưa cấu hình Supabase Storage (SUPABASE_URL, SUPABASE_SECRET_KEY).");
  if (input.bytes.byteLength > MAX_NATIVE_FILE_BYTES) throw new NativeFileError("Tệp vượt quá 20MB.");

  let { bytes, contentType } = input;
  contentType = contentType.split(";")[0].trim().toLowerCase() || "application/octet-stream";
  if (contentType.startsWith("image/")) {
    try {
      ({ bytes, contentType } = await compressImage(bytes, contentType));
    } catch {
      throw new NativeFileError("Không đọc được ảnh này — file có thể bị hỏng hoặc không phải ảnh.");
    }
  }

  const extension = EXTENSION_BY_TYPE[contentType] ?? "bin";
  const key = `${galleryId}/${randomUUID()}.${extension}`;
  const upload = () => store.upload(key, bytes, { contentType, upsert: false, cacheControl: "31536000" });
  let { error } = await upload();
  if (error && /bucket not found/i.test(error.message)) {
    await ensureBucket(BUCKET);
    ({ error } = await upload());
  }
  if (error) throw new NativeFileError("Không lưu được tệp lên Supabase Storage. Thử lại sau.");

  const baseName = (input.name || "file").replace(/\.[^.]+$/, "").slice(0, 90) || "file";
  return { url: nativeFileUrl(key), name: `${baseName}.${extension}` };
}

export async function readNativeFile(key: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!isSafeKey(key)) return null;
  const store = storageBucket(BUCKET);
  if (!store) return null;
  const { data, error } = await store.download(key);
  if (error || !data) return null;
  const extension = key.split(".").pop() ?? "";
  return { bytes: Buffer.from(await data.arrayBuffer()), contentType: TYPE_BY_EXTENSION[extension] ?? "application/octet-stream" };
}

/** Every file a gallery holds, gone — for a native gallery deleted for good. */
export async function removeNativeFiles(galleryId: string): Promise<void> {
  const store = storageBucket(BUCKET);
  if (!store || !/^[A-Za-z0-9_-]+$/.test(galleryId)) return;
  for (;;) {
    const { data, error } = await store.list(galleryId, { limit: 1000 });
    if (error || !data || data.length === 0) return;
    const { error: removeError } = await store.remove(data.map((file) => `${galleryId}/${file.name}`));
    if (removeError) return;
    if (data.length < 1000) return;
  }
}

/** Downloads a file Notion holds, before its signed link dies, and keeps it as a native file. */
export async function copyRemoteFile(
  galleryId: string,
  url: string,
  name?: string,
): Promise<{ url: string; name: string } | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > MAX_NATIVE_FILE_BYTES) return null;
    const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim() || guessType(name ?? url);
    return await storeNativeFile(galleryId, { bytes, contentType, name });
  } catch {
    return null;
  }
}

function guessType(name: string): string {
  const extension = name.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
  return TYPE_BY_EXTENSION[extension === "jpeg" ? "jpg" : extension] ?? "application/octet-stream";
}
