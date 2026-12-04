import { revalidatePath } from "next/cache";
import { isFullPage, type CreatePageParameters } from "@notionhq/client";
import { db } from "@/lib/db";
import { MAX_SET_IMAGES } from "@/lib/card-preview";
import { TITLE_FIELD_ID } from "@/lib/card-layout";
import {
  buildClipSchema,
  clipError,
  clipRequestProblem,
  clipSnapshot,
  fullDataSource,
  loadClipGallery,
  type ClipField,
  type ClipImageTarget,
} from "@/lib/clip";
import { coverPayload, imageBlock, type NotionImage } from "@/lib/cover-write";
import { workspaceClient } from "@/lib/gallery-client";
import { patchGalleryNotionSnapshot } from "@/lib/gallery-notion-cache";
import { NativeWriteError } from "@/lib/native-values";
import { buildPropertyUpdate } from "@/lib/notion-write";
import { parseGalleryConfig } from "@/lib/notion-cover";
import { NOTION_PROBLEM_COPY, NotionAccessError, classifyNotionError } from "@/lib/notion-errors";
import { notionPageUrl } from "@/lib/notion-url";

type Handle =
  | { kind: "upload"; id: string; name: string }
  | { kind: "external"; url: string; name: string }
  | { kind: "set"; fileKey: string; thumbKey: string };

type ClipBody = {
  values?: Record<string, unknown>;
  images?: Record<string, unknown>;
};

/**
 * Creates the item the clipper filled in: the values, and the pictures it uploaded ahead
 * through ./images. The same write as the "+ Thêm item" form — values into a new page,
 * nothing about the database's structure.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/clip/[galleryId]/items">) {
  const refused = clipRequestProblem(request);
  if (refused) return refused;
  const { galleryId } = await ctx.params;

  const { ownerId, gallery } = await loadClipGallery(galleryId);
  if (!ownerId) return clipError("Cần đăng nhập Hallery.", 401);
  if (!gallery) return clipError("Gallery không còn tồn tại.", 404);

  const body = (await request.json().catch(() => null)) as ClipBody | null;
  if (!body || typeof body !== "object") return clipError("Yêu cầu không hợp lệ.");

  let schema;
  try {
    const dataSource = fullDataSource(await clipSnapshot(gallery));
    if (!dataSource) return clipError("Không đọc được cấu trúc database.", 502);
    schema = buildClipSchema(gallery, dataSource);
  } catch (error) {
    if (error instanceof NotionAccessError) return clipError("Không đọc được database từ Notion.", 502);
    throw error;
  }

  // Values: each one checked against the field it claims to be, through the form's own parser.
  const properties: Record<string, unknown> = {};
  const lastValues: Record<string, string> = {};
  const values = body.values && typeof body.values === "object" ? body.values : {};
  for (const field of schema.fields) {
    const raw = values[field.id];
    const entered = enteredStrings(field, raw);
    if (field.required && entered.length === 0) return clipError(`"${field.label}" là bắt buộc.`);
    if (entered.length === 0 && !(field.type === "checkbox" && raw === true)) continue;

    const form = new FormData();
    if (field.type === "checkbox") {
      if (raw === true) form.set("v", "on");
    } else {
      for (const value of entered) form.append("v", value);
    }
    const update = buildPropertyUpdate(field.type, form, "v");
    if (!update) return clipError(`"${field.label}" có giá trị không hợp lệ.`);
    properties[field.id] = update;
    if (entered.length) lastValues[field.type === "title" ? TITLE_FIELD_ID : field.id] = entered.join(", ");
  }

  // Pictures, by where they go.
  const imagesIn = body.images && typeof body.images === "object" ? body.images : {};
  let cover: NotionImage | null = null;
  let content: NotionImage | null = null;
  const sets: { setId: string; handles: Extract<Handle, { kind: "set" }>[] }[] = [];
  for (const [key, list] of Object.entries(imagesIn)) {
    const target = schema.imageTargets.find((t) => t.key === key);
    if (!target) return clipError("Một chỗ đặt ảnh không còn trong gallery — mở lại tiện ích.");
    const handles = (Array.isArray(list) ? list : []).map((entry) => parseHandle(entry, galleryId)).filter((h): h is Handle => h !== null);
    if (handles.length === 0) continue;
    const placed = placeImages(target, handles.slice(0, target.max), properties);
    if (placed.problem) return clipError(placed.problem);
    if (target.kind === "cover") cover = placed.pageImage ?? null;
    if (target.kind === "content") content = placed.pageImage ?? null;
    if (target.kind === "set") {
      const stored = handles.filter((h): h is Extract<Handle, { kind: "set" }> => h.kind === "set");
      sets.push({ setId: key.slice("set:".length), handles: stored.slice(0, MAX_SET_IMAGES) });
    }
  }

  const notion = workspaceClient(gallery.workspace);
  let created: Awaited<ReturnType<typeof notion.pages.create>>;
  try {
    created = await notion.pages.create({
      parent: { data_source_id: gallery.notionDataSourceId },
      properties: properties as CreatePageParameters["properties"],
      ...(cover ? { cover: coverPayload(cover) } : {}),
      ...(content ? { children: [imageBlock(content)] } : {}),
    });
  } catch (error) {
    if (error instanceof NativeWriteError) return clipError(`${error.message} Item chưa được tạo.`);
    const problem = classifyNotionError(error);
    console.error("Clipper create failed", error);
    return clipError(
      problem === "unavailable"
        ? "Notion từ chối request. Có thể một giá trị không khớp kiểu property, hoặc ảnh tải lên đã quá 1 giờ."
        : `${NOTION_PROBLEM_COPY[problem].title}. ${NOTION_PROBLEM_COPY[problem].body}`,
      502,
    );
  }

  // The item exists from here on; nothing below may turn that into an error, or a retry
  // would make a duplicate.
  const warnings: string[] = [];
  try {
    for (const { setId, handles } of sets) {
      await db.itemImage.createMany({
        data: handles.map((handle, index) => ({
          galleryId,
          pageId: created.id,
          setId,
          fileKey: handle.fileKey,
          thumbKey: handle.thumbKey,
          sortOrder: index,
        })),
      });
    }
  } catch (error) {
    console.error("Clipper image-set rows failed", error);
    warnings.push("Item đã tạo nhưng chưa gắn được ảnh preview.");
  }
  try {
    const fresh = await db.gallery.findUnique({ where: { id: galleryId }, select: { displayConfig: true } });
    if (fresh && Object.keys(lastValues).length) {
      const latest = parseGalleryConfig(fresh.displayConfig);
      latest.formLastValues = { ...latest.formLastValues, ...lastValues };
      await db.gallery.update({ where: { id: galleryId }, data: { displayConfig: JSON.stringify(latest) } });
    }
    const page = isFullPage(created) ? created : await notion.pages.retrieve({ page_id: created.id });
    if (isFullPage(page)) await patchGalleryNotionSnapshot(galleryId, page);
  } catch (error) {
    console.error("Clipper post-create bookkeeping failed", error);
  }
  revalidatePath(`/galleries/${galleryId}`);

  return Response.json({
    pageId: created.id,
    halleryUrl: `/galleries/${galleryId}/items/${created.id}`,
    notionUrl: gallery.source === "native" ? null : notionPageUrl(created.id),
    warnings,
  });
}

/** The strings a value carries, empty ones dropped. A checkbox has none to speak of. */
function enteredStrings(field: ClipField, raw: unknown): string[] {
  if (field.type === "checkbox") return raw === true ? ["on"] : [];
  const list = Array.isArray(raw) ? raw : raw === null || raw === undefined ? [] : [raw];
  const strings = list
    .filter((v) => typeof v === "string" || typeof v === "number")
    .map((v) => String(v).trim())
    .filter(Boolean);
  if (field.type === "multi_select") return [...new Set(strings.map((s) => s.replace(/,/g, " ").trim().slice(0, 100)))].slice(0, 100);
  if (field.type === "select" || field.type === "status") return strings.slice(0, 1).map((s) => s.replace(/,/g, " ").slice(0, 100));
  // Notion takes up to 100 rich-text parts of 2,000 characters; more would be refused.
  return strings.slice(0, 1).map((s) => s.slice(0, 100 * 2000));
}

function parseHandle(entry: unknown, galleryId: string): Handle | null {
  if (!entry || typeof entry !== "object") return null;
  const handle = entry as Record<string, unknown>;
  const name = typeof handle.name === "string" && handle.name ? handle.name.slice(0, 100) : "image";
  if (handle.kind === "upload" && typeof handle.id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(handle.id)) {
    return { kind: "upload", id: handle.id, name };
  }
  if (handle.kind === "external" && typeof handle.url === "string") {
    const url = handle.url;
    // A link out to the web, or one of this gallery's own stored files.
    if (/^https?:\/\/\S+$/i.test(url) || url.startsWith(`/api/files/${galleryId}/`)) return { kind: "external", url, name };
    return null;
  }
  if (handle.kind === "set" && typeof handle.fileKey === "string" && typeof handle.thumbKey === "string") {
    // Only pictures stored under this gallery's own folder.
    const ok = (key: string) => key.startsWith(`${galleryId}/`) && /^[A-Za-z0-9_-]+\/[A-Za-z0-9-]+(-t)?\.webp$/.test(key);
    if (ok(handle.fileKey) && ok(handle.thumbKey)) return { kind: "set", fileKey: handle.fileKey, thumbKey: handle.thumbKey };
  }
  return null;
}

/**
 * Puts pictures into the payload for their target. A page cover or body picture is not a
 * property, so it comes back for the create call to place.
 */
function placeImages(
  target: ClipImageTarget,
  handles: Handle[],
  properties: Record<string, unknown>,
): { problem?: string; pageImage?: NotionImage } {
  if (target.kind === "set") return handles.every((h) => h.kind === "set") ? {} : { problem: "Ảnh preview gửi sai dạng." };
  const images = handles.filter((h): h is Exclude<Handle, { kind: "set" }> => h.kind !== "set");
  if (images.length === 0) return {};
  const propertyId = target.key.startsWith("prop:") ? target.key.slice("prop:".length) : null;

  if (target.kind === "cover" || target.kind === "content") return { pageImage: images[0] };
  if (target.kind === "url" && propertyId) {
    const first = images[0];
    if (first.kind !== "external") return { problem: `"${target.label}" chỉ nhận link ảnh.` };
    properties[propertyId] = { url: first.url };
    return {};
  }
  if (target.kind === "files" && propertyId) {
    properties[propertyId] = {
      files: images.map((image) =>
        image.kind === "upload"
          ? { type: "file_upload", file_upload: { id: image.id }, name: image.name }
          : { type: "external", external: { url: image.url }, name: image.name },
      ),
    };
  }
  return {};
}
