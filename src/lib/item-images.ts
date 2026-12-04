import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { db } from "@/lib/db";
import { ensureBucket, storageBucket } from "@/lib/blob-store";
import { nativeFileUrl } from "@/lib/native-file-url";
import type { ItemImageView } from "@/lib/card-preview";

/**
 * Pictures of Hallery's own image properties (see lib/card-preview). Kept in the private
 * `files` bucket under the gallery's folder, so /api/files serves them behind the same
 * ownership check as a native gallery's files, and purging a gallery takes them along.
 *
 * Each picture is stored twice: Full HD WebP for opening, and a 480px thumbnail for the
 * 3 × 2 frame — six full pictures would be a few MB on every hover.
 */

const BUCKET = "files";
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_LONG_EDGE = 1920;
const MAX_SHORT_EDGE = 1080;
const THUMB_EDGE = 480;

export class ItemImageError extends Error {}

export function imageView(row: { id: string; fileKey: string; thumbKey: string }): ItemImageView {
  return { id: row.id, url: nativeFileUrl(row.fileKey), thumbUrl: nativeFileUrl(row.thumbKey) };
}

/** Shrinks and stores one picture; returns the two bucket keys. */
export async function storeItemImage(galleryId: string, bytes: Buffer): Promise<{ fileKey: string; thumbKey: string }> {
  const store = storageBucket(BUCKET);
  if (!store) throw new ItemImageError("Chưa cấu hình Supabase Storage (SUPABASE_URL, SUPABASE_SECRET_KEY).");
  if (bytes.byteLength > MAX_BYTES) throw new ItemImageError("Ảnh vượt quá 20MB.");

  let full: Buffer;
  let thumb: Buffer;
  try {
    const meta = await sharp(bytes).metadata();
    const width = meta.autoOrient?.width ?? meta.width ?? 0;
    const height = meta.autoOrient?.height ?? meta.height ?? 0;
    const landscape = width >= height;
    full = await sharp(bytes)
      .rotate()
      .resize({
        width: landscape ? MAX_LONG_EDGE : MAX_SHORT_EDGE,
        height: landscape ? MAX_SHORT_EDGE : MAX_LONG_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer();
    thumb = await sharp(bytes)
      .rotate()
      .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: "outside", withoutEnlargement: true })
      .webp({ quality: 74 })
      .toBuffer();
  } catch {
    throw new ItemImageError("Không đọc được ảnh này — file có thể bị hỏng hoặc không phải ảnh.");
  }

  const base = `${galleryId}/${randomUUID()}`;
  const fileKey = `${base}.webp`;
  const thumbKey = `${base}-t.webp`;
  const put = (key: string, data: Buffer) =>
    store.upload(key, data, { contentType: "image/webp", upsert: false, cacheControl: "31536000" });
  let { error } = await put(fileKey, full);
  if (error && /bucket not found/i.test(error.message)) {
    await ensureBucket(BUCKET);
    ({ error } = await put(fileKey, full));
  }
  if (!error) ({ error } = await put(thumbKey, thumb));
  if (error) {
    await store.remove([fileKey, thumbKey]).catch(() => undefined);
    throw new ItemImageError("Không lưu được ảnh lên Supabase Storage. Thử lại sau.");
  }
  return { fileKey, thumbKey };
}

/** Best effort: a file left behind costs storage, never a broken page. */
export async function removeItemImageFiles(rows: { fileKey: string; thumbKey: string }[]): Promise<void> {
  const store = storageBucket(BUCKET);
  if (!store || rows.length === 0) return;
  const keys = rows.flatMap((row) => [row.fileKey, row.thumbKey]);
  for (let index = 0; index < keys.length; index += 500) {
    await store.remove(keys.slice(index, index + 500)).catch(() => undefined);
  }
}

/**
 * A pasted link is fetched and kept as a copy: other sites block hotlinking or move their
 * files, and the 3 × 2 frame needs the thumbnail anyway. Only public http(s) hosts.
 *
 * `referer` is the page the picture was seen on: sites that refuse hotlinks let a request
 * through when it says it comes from their own page (the web clipper passes it).
 */
export async function fetchImageBytes(url: string, options: { referer?: string } = {}): Promise<Buffer> {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new ItemImageError("Link ảnh không hợp lệ.");
  }
  if (!/^https?:$/.test(parsed.protocol) || isPrivateHost(parsed.hostname)) {
    throw new ItemImageError("Link ảnh phải là địa chỉ http(s) công khai.");
  }
  const referer = options.referer && /^https?:\/\//i.test(options.referer) ? options.referer : null;
  const response = await fetch(parsed, {
    signal: AbortSignal.timeout(20_000),
    ...(referer ? { headers: { Referer: referer } } : {}),
  }).catch(() => null);
  if (!response?.ok) throw new ItemImageError("Không tải được ảnh từ link này.");
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type && !type.startsWith("image/") && type !== "application/octet-stream") {
    throw new ItemImageError("Link này không trỏ tới một ảnh.");
  }
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) throw new ItemImageError("Ảnh vượt quá 20MB.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) throw new ItemImageError("Ảnh vượt quá 20MB.");
  return bytes;
}

function isPrivateHost(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal")) return true;
  if (name === "::1" || name.startsWith("fc") || name.startsWith("fd") || name.startsWith("fe80")) return name.includes(":");
  const ip = name.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!ip) return false;
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Every item's pictures for these pages, by page and then by image property, in order. */
export async function itemImagesFor(
  galleryId: string,
  pageIds: string[],
): Promise<Map<string, Map<string, ItemImageView[]>>> {
  const out = new Map<string, Map<string, ItemImageView[]>>();
  if (pageIds.length === 0) return out;
  const rows = await db.itemImage.findMany({
    where: { galleryId, pageId: { in: pageIds } },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, pageId: true, setId: true, fileKey: true, thumbKey: true },
  });
  for (const row of rows) {
    let bySet = out.get(row.pageId);
    if (!bySet) out.set(row.pageId, (bySet = new Map()));
    const list = bySet.get(row.setId) ?? [];
    list.push(imageView(row));
    bySet.set(row.setId, list);
  }
  return out;
}
