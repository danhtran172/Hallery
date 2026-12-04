import { buildClipSchema, clipError, clipRequestProblem, clipSnapshot, fullDataSource, loadClipGallery } from "@/lib/clip";
import { ImageError, MAX_UPLOAD_BYTES } from "@/lib/cover-write";
import { workspaceClient } from "@/lib/gallery-client";
import { toGalleryImage } from "@/lib/gallery-image";
import { ItemImageError, fetchImageBytes, storeItemImage } from "@/lib/item-images";
import { NotionAccessError } from "@/lib/notion-errors";

/**
 * One picture for an item the clipper is about to create, uploaded ahead of it: a Notion
 * gallery's picture goes to Notion as a file upload (attached by the create within the
 * hour), a native gallery's into Hallery's storage, and an image property's ("Ảnh preview")
 * into the bucket until the item exists to own it. One per request, so a page with a dozen
 * pictures never meets a body limit; the answer is a handle the create call passes back.
 *
 * Body (multipart): `target` (an image target key), and `file` — or `url` (+ `referer`, the
 * page it was on) when the extension could not read the bytes itself.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/clip/[galleryId]/images">) {
  const refused = clipRequestProblem(request);
  if (refused) return refused;
  const { galleryId } = await ctx.params;

  const { ownerId, gallery } = await loadClipGallery(galleryId);
  if (!ownerId) return clipError("Cần đăng nhập Hallery.", 401);
  if (!gallery) return clipError("Gallery không còn tồn tại.", 404);

  const form = await request.formData().catch(() => null);
  if (!form) return clipError("Yêu cầu không hợp lệ.");
  const targetKey = String(form.get("target") ?? "");

  let target;
  try {
    const dataSource = fullDataSource(await clipSnapshot(gallery));
    if (!dataSource) return clipError("Không đọc được cấu trúc database.", 502);
    target = buildClipSchema(gallery, dataSource).imageTargets.find((t) => t.key === targetKey);
  } catch (error) {
    if (error instanceof NotionAccessError) return clipError("Không đọc được database từ Notion.", 502);
    throw error;
  }
  if (!target) return clipError("Chỗ đặt ảnh này không còn trong gallery.");

  const url = String(form.get("url") ?? "").trim();
  const referer = String(form.get("referer") ?? "").trim() || undefined;
  const sent = form.get("file");
  // A URL property points, it does not hold: the link is the value, nothing to upload.
  if (target.kind === "url") {
    if (!/^https?:\/\//i.test(url)) return clipError("Property này chỉ nhận link ảnh.");
    return Response.json({ handle: { kind: "external", url, name: nameFromUrl(url) } });
  }

  try {
    let file: File;
    if (sent instanceof File && sent.size > 0) {
      file = sent;
    } else if (url) {
      const bytes = await fetchImageBytes(url, { referer });
      file = new File([new Uint8Array(bytes)], nameFromUrl(url), { type: sniffImageType(bytes) });
    } else {
      return clipError("Chưa có ảnh nào để tải lên.");
    }
    if (file.size > MAX_UPLOAD_BYTES) return clipError("Ảnh vượt quá 20MB.");

    if (target.kind === "set") {
      const stored = await storeItemImage(galleryId, Buffer.from(await file.arrayBuffer()));
      return Response.json({ handle: { kind: "set", ...stored } });
    }
    const image = await toGalleryImage(
      workspaceClient(gallery.workspace),
      { file },
      gallery.source === "native" ? galleryId : null,
    );
    return Response.json({ handle: image });
  } catch (error) {
    if (error instanceof ImageError || error instanceof ItemImageError) return clipError(error.message);
    console.error("Clipper image upload failed", error);
    return clipError("Không tải được ảnh lên. Thử lại sau giây lát.", 500);
  }
}

function nameFromUrl(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "image").slice(0, 100) || "image";
  } catch {
    return "image";
  }
}

/** What the bytes are, read from their first few — a server's content-type is often wrong. */
function sniffImageType(bytes: Buffer): string {
  const head = bytes.subarray(0, 256).toString("utf8").trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  const hex = bytes.subarray(0, 12).toString("hex");
  if (hex.startsWith("ffd8ff")) return "image/jpeg";
  if (hex.startsWith("89504e47")) return "image/png";
  if (hex.startsWith("47494638")) return "image/gif";
  if (hex.startsWith("52494646") && hex.slice(16, 24) === "57454250") return "image/webp";
  if (hex.slice(8, 16) === "66747970" && /^(61766966|61766973)$/.test(hex.slice(16, 24))) return "image/avif";
  throw new ImageError("Link này không trỏ tới một ảnh.");
}
