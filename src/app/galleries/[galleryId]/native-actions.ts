"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { currentOwnerId, galleryOf } from "@/lib/auth/access";
import { convertGalleryToNative, type ConvertResult } from "@/lib/native-convert";
import {
  addNativeColumn,
  categoryTablesFor,
  deleteNativeColumn,
  nativeCreatePage,
  renameNativeColumn,
  setCategoryTable,
  setNativeCategoryConfig,
  setNativeFormula,
  setNativeKeyConfig,
} from "@/lib/native-store";
import { parseFormulaDoc } from "@/lib/formula";
import { NativeWriteError } from "@/lib/native-values";
import { parseCategoryRefConfig } from "@/lib/category-ref";

/**
 * Moves a Notion gallery's data into Hallery's own tables, for good. The Notion database is
 * left exactly as it is — it just stops being read.
 */
export async function convertToNative(galleryId: string): Promise<ConvertResult> {
  const ownerId = await currentOwnerId();
  try {
    const result = await convertGalleryToNative(galleryId, ownerId);
    if (!result.error) revalidatePath("/", "layout");
    return result;
  } catch (error) {
    console.error("Conversion to native failed", error);
    return { error: "Chuyển không thành công — gallery vẫn đọc từ Notion như cũ. Thử lại sau giây lát." };
  }
}

type ColumnResult = { error: string | null };

/** Runs a structure change on one of the caller's native galleries. */
async function onNativeGallery(galleryId: string, change: () => Promise<void>): Promise<ColumnResult> {
  const ownerId = await currentOwnerId();
  const gallery = await db.gallery.findFirst({
    where: { id: galleryId, ...galleryOf(ownerId) },
    select: { source: true, deletedAt: true },
  });
  if (!gallery || gallery.deletedAt) return { error: "Gallery không còn tồn tại." };
  // A Notion database's structure is Notion's; Hallery never changes it.
  if (gallery.source !== "native") return { error: "Chỉ sửa được cột của gallery lưu trên Hallery." };
  try {
    await change();
  } catch (error) {
    if (error instanceof NativeWriteError) return { error: error.message };
    console.error("Native column change failed", error);
    return { error: "Không lưu được thay đổi. Thử lại sau giây lát." };
  }
  revalidatePath(`/galleries/${galleryId}`, "layout");
  return { error: null };
}

/** Adds a column; answers with its id, so a new formula column can open its editor at once. */
export async function addColumn(galleryId: string, name: string, type: string): Promise<ColumnResult & { id?: string }> {
  let id: string | undefined;
  const result = await onNativeGallery(galleryId, async () => {
    id = await addNativeColumn(galleryId, { name, type });
  });
  return { ...result, id };
}

export async function renameColumn(galleryId: string, propertyId: string, name: string): Promise<ColumnResult> {
  return onNativeGallery(galleryId, () => renameNativeColumn(galleryId, propertyId, name));
}

export async function deleteColumn(galleryId: string, propertyId: string): Promise<ColumnResult> {
  return onNativeGallery(galleryId, () => deleteNativeColumn(galleryId, propertyId));
}

/** Saves the blocks of a formula column; every record's value is worked out again. */
export async function saveFormula(galleryId: string, propertyId: string, doc: unknown): Promise<ColumnResult> {
  const parsed = parseFormulaDoc(doc);
  if (!parsed) return { error: "Công thức không hợp lệ — tải lại trang rồi thử lại." };
  return onNativeGallery(galleryId, () => setNativeFormula(galleryId, propertyId, parsed));
}

/** Saves a key column's rule; records keep their numbers unless `renumber` asks otherwise. */
export async function saveKeyConfig(
  galleryId: string,
  propertyId: string,
  config: unknown,
  renumber: boolean,
): Promise<ColumnResult> {
  return onNativeGallery(galleryId, () => setNativeKeyConfig(galleryId, propertyId, config, renumber === true));
}

/** Points a Category column at its table and picks the (up to two) fields its picker shows. */
export async function saveCategoryConfig(galleryId: string, propertyId: string, config: unknown): Promise<ColumnResult> {
  return onNativeGallery(galleryId, () => setNativeCategoryConfig(galleryId, propertyId, config));
}

/** Makes this gallery a Category table, or an ordinary table again. */
export async function markCategoryTable(galleryId: string, on: boolean): Promise<ColumnResult> {
  const result = await onNativeGallery(galleryId, () => setCategoryTable(galleryId, on === true));
  if (!result.error) revalidatePath("/", "layout");
  return result;
}

/**
 * Adds a category from a picker: a new record, by name, in the Category table a column of
 * this gallery points at. Answers with its id so the picker can choose it at once.
 */
export async function createCategory(
  galleryId: string,
  propertyId: string,
  name: string,
): Promise<{ error: string | null; id?: string }> {
  const ownerId = await currentOwnerId();
  const gallery = await db.gallery.findFirst({
    where: { id: galleryId, ...galleryOf(ownerId), source: "native", deletedAt: null },
    select: { id: true },
  });
  if (!gallery) return { error: "Gallery không còn tồn tại." };
  const title = name.trim().slice(0, 200);
  if (!title) return { error: "Đặt tên cho category." };
  const property = await db.nativeProperty.findUnique({ where: { galleryId_id: { galleryId, id: propertyId } } });
  if (!property || property.type !== "category") return { error: "Cột này không còn là cột Category." };
  const target = parseCategoryRefConfig(property.config).gallery_id;
  // Only into a Category table of the same workspace — the same check the column's setup made.
  if (!(await categoryTablesFor(galleryId)).some((table) => table.id === target)) {
    return { error: "Bảng Category của cột này không còn tồn tại." };
  }
  try {
    const page = await nativeCreatePage(target, { properties: { title: { title: [{ text: { content: title } }] } } });
    revalidatePath(`/galleries/${target}`);
    return { error: null, id: page.id };
  } catch (error) {
    if (error instanceof NativeWriteError) return { error: error.message };
    console.error("Category create failed", error);
    return { error: "Không tạo được category. Thử lại sau giây lát." };
  }
}
