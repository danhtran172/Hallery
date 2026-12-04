"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { currentOwnerId, galleryOf, ownsGallery } from "@/lib/auth/access";
import { parseGalleryConfig } from "@/lib/notion-cover";
import { parseViewLayoutConfig, viewLayoutConfig } from "@/lib/gallery-view";
import { TITLE_FIELD_ID } from "@/lib/card-layout";
import {
  IMAGE_SET_PREFIX,
  MAX_SET_IMAGES,
  MAX_SET_NAME,
  defaultPreviewConfig,
  isImageSetId,
  parseImageSets,
  parsePreviewConfig,
  type CardPreviewConfig,
  type ImageSetDef,
  type ItemImageView,
} from "@/lib/card-preview";
import { ItemImageError, fetchImageBytes, imageView, removeItemImageFiles, storeItemImage } from "@/lib/item-images";

type Result = { error: string | null };
const GONE = "Gallery không còn tồn tại.";

function refresh(galleryId: string) {
  revalidatePath(`/galleries/${galleryId}`);
  revalidatePath(`/galleries/${galleryId}/items/[pageId]`, "page");
}

async function ownedGallery(galleryId: string) {
  return db.gallery.findFirst({
    where: { id: galleryId, deletedAt: null, ...galleryOf(await currentOwnerId()) },
    select: { id: true, displayConfig: true, propertyConfigs: { select: { notionPropertyId: true, notionPropertyType: true, disabled: true, isMissing: true } } },
  });
}

/* ── The preview of a view ──────────────────────────────────────────────── */

/**
 * Stores a view's preview. Ids that name nothing the gallery has any more are dropped, so a
 * stale editor cannot keep a deleted property in the panel.
 */
export async function savePreviewConfig(galleryId: string, viewId: string, input: CardPreviewConfig): Promise<Result> {
  const gallery = await ownedGallery(galleryId);
  if (!gallery) return { error: GONE };
  const view = await db.galleryView.findFirst({ where: { id: viewId, galleryId } });
  if (!view) return { error: "View này không còn tồn tại." };

  const galleryConfig = parseGalleryConfig(gallery.displayConfig);
  const known = new Set([
    ...gallery.propertyConfigs.filter((p) => !p.disabled && !p.isMissing).map((p) => p.notionPropertyId),
    ...parseImageSets(galleryConfig.imageSets).map((set) => set.id),
  ]);
  const parsed = parsePreviewConfig(input);
  if (!parsed) return { error: "Cấu hình preview không hợp lệ." };
  parsed.fields = parsed.fields.filter((field) => field.id !== TITLE_FIELD_ID && known.has(field.id));

  const config = parseViewLayoutConfig(view.layoutConfig, galleryConfig);
  config.preview = parsed;
  await db.galleryView.update({ where: { id: view.id }, data: { layoutConfig: viewLayoutConfig(config) } });
  refresh(galleryId);
  return { error: null };
}

/** The quick switch in the Tuỳ chỉnh menu. Switching on for the first time starts from the default. */
export async function setPreviewEnabled(galleryId: string, viewId: string, enabled: boolean): Promise<Result> {
  const gallery = await ownedGallery(galleryId);
  if (!gallery) return { error: GONE };
  const view = await db.galleryView.findFirst({ where: { id: viewId, galleryId } });
  if (!view) return { error: "View này không còn tồn tại." };
  const galleryConfig = parseGalleryConfig(gallery.displayConfig);
  const config = parseViewLayoutConfig(view.layoutConfig, galleryConfig);
  const current =
    parsePreviewConfig(config.preview) ??
    defaultPreviewConfig(
      gallery.propertyConfigs
        .filter((p) => !p.disabled && !p.isMissing && p.notionPropertyType !== "title" && p.notionPropertyType !== "button")
        .map((p) => p.notionPropertyId),
      parseImageSets(galleryConfig.imageSets),
    );
  config.preview = { ...current, enabled };
  await db.galleryView.update({ where: { id: view.id }, data: { layoutConfig: viewLayoutConfig(config) } });
  refresh(galleryId);
  return { error: null };
}

/* ── Image properties of the gallery ────────────────────────────────────── */

async function writeImageSets(galleryId: string, displayConfig: string, sets: ImageSetDef[]) {
  const config = parseGalleryConfig(displayConfig);
  config.imageSets = sets;
  await db.gallery.update({ where: { id: galleryId }, data: { displayConfig: JSON.stringify(config) } });
}

export async function createImageSet(
  galleryId: string,
  name: string,
): Promise<{ error: string } | { error: null; set: ImageSetDef }> {
  const gallery = await ownedGallery(galleryId);
  if (!gallery) return { error: GONE };
  const sets = parseImageSets(parseGalleryConfig(gallery.displayConfig).imageSets);
  if (sets.length >= 10) return { error: "Tối đa 10 prop ảnh preview mỗi gallery." };
  const set = {
    id: `${IMAGE_SET_PREFIX}${randomUUID().slice(0, 8)}`,
    name: name.trim().slice(0, MAX_SET_NAME) || (sets.length ? `Ảnh preview ${sets.length + 1}` : "Ảnh preview"),
  };
  await writeImageSets(galleryId, gallery.displayConfig, [...sets, set]);
  refresh(galleryId);
  return { error: null, set };
}

export async function renameImageSet(galleryId: string, setId: string, name: string): Promise<Result> {
  const gallery = await ownedGallery(galleryId);
  if (!gallery) return { error: GONE };
  const trimmed = name.trim().slice(0, MAX_SET_NAME);
  if (!trimmed) return { error: "Tên không được để trống." };
  const sets = parseImageSets(parseGalleryConfig(gallery.displayConfig).imageSets);
  if (!sets.some((set) => set.id === setId)) return { error: "Prop này không còn tồn tại." };
  await writeImageSets(
    galleryId,
    gallery.displayConfig,
    sets.map((set) => (set.id === setId ? { ...set, name: trimmed } : set)),
  );
  refresh(galleryId);
  return { error: null };
}

/** Removes the property and every picture in it, from every item. The editor asks first. */
export async function deleteImageSet(galleryId: string, setId: string): Promise<Result> {
  const gallery = await ownedGallery(galleryId);
  if (!gallery) return { error: GONE };
  const sets = parseImageSets(parseGalleryConfig(gallery.displayConfig).imageSets);
  await writeImageSets(galleryId, gallery.displayConfig, sets.filter((set) => set.id !== setId));
  const rows = await db.itemImage.findMany({ where: { galleryId, setId }, select: { fileKey: true, thumbKey: true } });
  await db.itemImage.deleteMany({ where: { galleryId, setId } });
  await removeItemImageFiles(rows);
  refresh(galleryId);
  return { error: null };
}

/* ── Pictures of one item ───────────────────────────────────────────────── */

type ImagesResult = { error: string | null; images: ItemImageView[] };

async function setImages(galleryId: string, pageId: string, setId: string): Promise<ItemImageView[]> {
  const rows = await db.itemImage.findMany({
    where: { galleryId, pageId, setId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  return rows.map(imageView);
}

async function checkSet(galleryId: string, setId: string): Promise<string | null> {
  const gallery = await ownedGallery(galleryId);
  if (!gallery) return GONE;
  if (!isImageSetId(setId) || !parseImageSets(parseGalleryConfig(gallery.displayConfig).imageSets).some((set) => set.id === setId)) {
    return "Prop ảnh này không còn tồn tại.";
  }
  return null;
}

/**
 * Adds one picture — a file (`file`) or a link (`url`) — at the end of an item's image
 * property. One per call, so a 20 MB photo fits the server-action body limit and a batch
 * of pastes lands in the order it was made.
 */
export async function addItemImage(galleryId: string, pageId: string, setId: string, data: FormData): Promise<ImagesResult> {
  const problem = await checkSet(galleryId, setId);
  if (problem) return { error: problem, images: [] };
  if (!/^[A-Za-z0-9-]{8,64}$/.test(pageId)) return { error: "Item không hợp lệ.", images: [] };

  const count = await db.itemImage.count({ where: { galleryId, pageId, setId } });
  if (count >= MAX_SET_IMAGES) {
    return { error: `Đã đủ ${MAX_SET_IMAGES} ảnh — xoá bớt một ảnh trước.`, images: await setImages(galleryId, pageId, setId) };
  }

  try {
    const file = data.get("file");
    const url = String(data.get("url") ?? "").trim();
    let bytes: Buffer;
    if (file instanceof File && file.size > 0) {
      if (file.type && !file.type.startsWith("image/")) throw new ItemImageError("Chỉ nhận file ảnh.");
      bytes = Buffer.from(await file.arrayBuffer());
    } else if (url) {
      bytes = await fetchImageBytes(url);
    } else {
      throw new ItemImageError("Chưa có ảnh nào để thêm.");
    }
    const stored = await storeItemImage(galleryId, bytes);
    const last = await db.itemImage.findFirst({ where: { galleryId, pageId, setId }, orderBy: { sortOrder: "desc" } });
    await db.itemImage.create({
      data: { galleryId, pageId, setId, ...stored, sortOrder: (last?.sortOrder ?? -1) + 1 },
    });
  } catch (error) {
    if (!(error instanceof ItemImageError)) console.error("Item image upload failed", error);
    return {
      error: error instanceof ItemImageError ? error.message : "Không thêm được ảnh. Thử lại sau giây lát.",
      images: await setImages(galleryId, pageId, setId),
    };
  }
  refresh(galleryId);
  return { error: null, images: await setImages(galleryId, pageId, setId) };
}

export async function removeItemImage(galleryId: string, imageId: string): Promise<ImagesResult> {
  if (!(await ownsGallery(await currentOwnerId(), galleryId))) return { error: GONE, images: [] };
  const row = await db.itemImage.findFirst({ where: { id: imageId, galleryId } });
  if (!row) return { error: "Ảnh này đã bị xoá.", images: [] };
  await db.itemImage.delete({ where: { id: row.id } });
  await removeItemImageFiles([row]);
  refresh(galleryId);
  return { error: null, images: await setImages(galleryId, row.pageId, row.setId) };
}

/** Moves a picture one place earlier or later in its frame. */
export async function moveItemImage(galleryId: string, imageId: string, step: -1 | 1): Promise<ImagesResult> {
  if (!(await ownsGallery(await currentOwnerId(), galleryId))) return { error: GONE, images: [] };
  const row = await db.itemImage.findFirst({ where: { id: imageId, galleryId } });
  if (!row) return { error: "Ảnh này đã bị xoá.", images: [] };
  const rows = await db.itemImage.findMany({
    where: { galleryId, pageId: row.pageId, setId: row.setId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  const order = rows.map((entry) => entry.id);
  const from = order.indexOf(imageId);
  const to = from + step;
  if (from >= 0 && to >= 0 && to < order.length) {
    [order[from], order[to]] = [order[to], order[from]];
    await db.$transaction(order.map((id, index) => db.itemImage.update({ where: { id }, data: { sortOrder: index } })));
    refresh(galleryId);
  }
  return { error: null, images: await setImages(galleryId, row.pageId, row.setId) };
}
