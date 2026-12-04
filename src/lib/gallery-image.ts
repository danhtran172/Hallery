import type { Client } from "@notionhq/client";
import { ImageError, toNotionImage, type NotionImage, type PickedImage } from "@/lib/cover-write";
import { NativeFileError, copyRemoteFile, storeNativeFile } from "@/lib/native-files";

/**
 * A picked picture made ready for the gallery it is going into. A Notion gallery uploads
 * it to Notion (see cover-write.ts); a native gallery keeps it in Hallery's own storage,
 * shrunk to Full HD, and the value then holds a link to it.
 *
 * Server-only, unlike cover-write.ts, which the image picker also reads its constants from.
 */
export async function toGalleryImage(notion: Client, picked: PickedImage, nativeGalleryId: string | null): Promise<NotionImage> {
  if (!nativeGalleryId) return toNotionImage(notion, picked);

  if ("url" in picked) {
    // A link to somewhere else stays a link, as in Notion. Only Notion's own file links —
    // signed, dead within the hour — are fetched and kept.
    if (!/(^|\.)(notion\.so|amazonaws\.com|notion-static\.com)$/i.test(hostOf(picked.url))) {
      const name = decodeURIComponent(new URL(picked.url).pathname.split("/").pop() || "image").slice(0, 100);
      return { kind: "external", url: picked.url, name };
    }
    const copied = await copyRemoteFile(nativeGalleryId, picked.url, "image");
    if (!copied) throw new ImageError("Không tải được ảnh từ link này — link Notion có thể đã hết hạn.");
    return { kind: "external", url: copied.url, name: copied.name };
  }

  const file = picked.file;
  if (!file.type.startsWith("image/")) throw new ImageError("File này không phải ảnh.");
  try {
    const stored = await storeNativeFile(nativeGalleryId, {
      bytes: Buffer.from(await file.arrayBuffer()),
      contentType: file.type,
      name: file.name || "image",
    });
    return { kind: "external", url: stored.url, name: stored.name };
  } catch (error) {
    throw new ImageError(error instanceof NativeFileError ? error.message : "Không lưu được ảnh. Thử lại sau.");
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}
