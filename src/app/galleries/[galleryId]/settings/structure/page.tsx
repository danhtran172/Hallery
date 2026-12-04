import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { currentOwnerId, galleryOf } from "@/lib/auth/access";
import { SettingsHeader, settingsHref } from "@/components/settings-header";
import { viewTypeOf } from "@/lib/gallery-view";
import { categoryTablesFor, formulaSamplesOf, isCategoryTable, nativeColumns } from "@/lib/native-store";
import { NATIVE_PROPERTY_TYPES } from "@/lib/new-database";
import { formulaOf } from "@/lib/formula";
import { StructureEditor } from "./structure-editor";

export const metadata: Metadata = { title: "Cấu trúc" };

/** Type names for the columns a native gallery may hold, including ones only conversion brings. */
const TYPE_LABELS: Record<string, string> = {
  ...Object.fromEntries(NATIVE_PROPERTY_TYPES.map((entry) => [entry.type, entry.label])),
  title: "Tiêu đề",
  status: "Trạng thái",
  relation: "Liên kết",
  people: "Người",
  formula: "Công thức",
  rollup: "Rollup",
  unique_id: "ID",
  created_by: "Người tạo",
  last_edited_by: "Người sửa cuối",
};

/** Kinds no form can change — kept as they were when the gallery left Notion. */
const FROZEN = new Set(["formula", "rollup", "created_by", "last_edited_by", "people", "relation", "unique_id"]);

export default async function StructureSettingsPage({
  params,
  searchParams,
}: PageProps<"/galleries/[galleryId]/settings/structure">) {
  const { galleryId } = await params;
  const { view: viewParam, back } = await searchParams;
  const viewId = typeof viewParam === "string" ? viewParam : undefined;
  const backQuery = typeof back === "string" ? back : undefined;
  const gallery = await db.gallery.findFirst({
    where: { id: galleryId, ...galleryOf(await currentOwnerId()) },
    include: { views: { orderBy: { sortOrder: "asc" }, select: { id: true, layoutConfig: true } } },
  });
  if (!gallery) notFound();
  // A Notion database's structure is changed in Notion, never here.
  if (gallery.source !== "native") redirect(settingsHref(galleryId, "display", viewId, backQuery));

  const columns = await nativeColumns(galleryId);
  const [samples, categoryTables] = await Promise.all([
    // A few records for the formula editor to try its formula on as it is built.
    formulaSamplesOf(galleryId, columns),
    categoryTablesFor(galleryId),
  ]);

  return (
    <div className="mx-auto w-full max-w-3xl animate-page-in px-5 py-8 sm:px-8 sm:py-10">
      <SettingsHeader
        galleryId={galleryId}
        galleryName={gallery.name}
        native
        viewId={viewId}
        viewType={viewTypeOf(gallery.views.find((view) => view.id === viewId) ?? gallery.views[0])}
        back={backQuery}
        active="structure"
        description={
          gallery.convertedAt
            ? "Các cột của database. Gallery này đã chuyển từ Notion sang lưu trên Hallery — đổi ở đây không ảnh hưởng gì tới bản cũ trong Notion."
            : "Các cột của database. Dữ liệu nằm trong Hallery, nên thêm, đổi tên và xoá cột đều làm ở đây."
        }
      />
      <StructureEditor
        galleryId={galleryId}
        categoryTable={isCategoryTable(gallery)}
        categoryTables={categoryTables.filter((table) => table.id !== galleryId)}
        columns={columns.map((column) => ({
          id: column.id,
          name: column.name,
          type: column.type,
          typeLabel: TYPE_LABELS[column.type] ?? column.type,
          // A formula built in Hallery is worked out again on every change; one from Notion is not.
          frozen: FROZEN.has(column.type) && !(column.type === "formula" && formulaOf(column.config)),
        }))}
        schema={columns}
        samples={samples}
        types={NATIVE_PROPERTY_TYPES.map((entry) => ({ type: entry.type, label: entry.label }))}
      />
    </div>
  );
}
