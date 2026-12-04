"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Icon, type IconName } from "@/components/icons";
import { toast } from "@/components/toaster";
import { confirmDialog } from "@/components/confirm-dialog";
import { FormulaDialog, type FormulaSample } from "@/components/formula-builder";
import { formulaOf, formulaToText, type FormulaProperty } from "@/lib/formula";
import { describeKey, parseKeyConfig } from "@/lib/key-value";
import { parseCategoryRefConfig } from "@/lib/category-ref";
import { addColumn, deleteColumn, markCategoryTable, renameColumn } from "../../native-actions";
import { CategorySetupDialog, KeyRuleDialog, type CategoryTableChoice } from "./column-dialogs";

export type StructureColumn = { id: string; name: string; type: string; typeLabel: string; frozen: boolean };

/** A glyph per column kind, so a long list scans by kind as well as by name. */
const TYPE_ICONS: Record<string, IconName> = {
  title: "tag",
  files: "image",
  rich_text: "menu",
  number: "hash",
  select: "check",
  multi_select: "layers",
  status: "check",
  category: "tag",
  color: "palette",
  date: "sort",
  checkbox: "check",
  url: "link",
  email: "link",
  phone_number: "link",
  key: "key",
  formula: "function",
  created_time: "sort",
  last_edited_time: "sort",
  relation: "link",
};

/** Column kinds that need setting up before they do anything, and open that setup once added. */
const NEEDS_SETUP = new Set(["formula", "key", "category"]);

/**
 * A native gallery's columns: rename in place, delete, add at the end, and set up the kinds
 * that need it — a formula, a key's rule, which Category table a column picks from. Each
 * change lands at once — there is no draft to lose — and the gallery's views pick it up on
 * their next render.
 */
export function StructureEditor({
  galleryId,
  columns,
  types,
  schema,
  samples,
  categoryTable,
  categoryTables,
}: {
  galleryId: string;
  columns: StructureColumn[];
  types: { type: string; label: string }[];
  /** Every column with its config — what a formula can read. */
  schema: FormulaProperty[];
  samples: FormulaSample[];
  /** This gallery is a Category table other tables pick from. */
  categoryTable: boolean;
  /** Category tables in this workspace a Category column can point at (this one excluded). */
  categoryTables: CategoryTableChoice[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState(types[1]?.type ?? "rich_text");
  const [setup, setSetup] = useState<{ id: string; type: string } | null>(null);
  const setupColumn = setup ? schema.find((column) => column.id === setup.id) : undefined;
  const names = new Map(schema.map((column) => [column.id, column.name]));
  const tableNames = new Map(categoryTables.map((table) => [table.id, table.name]));

  function run<R extends { error: string | null }>(change: () => Promise<R>, done?: string, after?: (result: R) => void) {
    startTransition(async () => {
      try {
        const result = await change();
        if (result.error) {
          toast(result.error, "error");
          return;
        }
        if (done) toast(done);
        after?.(result);
        router.refresh();
      } catch {
        toast("Không lưu được thay đổi. Thử lại sau giây lát.", "error");
      }
    });
  }

  function rename(column: StructureColumn, value: string) {
    const next = value.trim();
    if (!next || next === column.name) return;
    run(() => renameColumn(galleryId, column.id, next));
  }

  async function remove(column: StructureColumn) {
    const sure = await confirmDialog({
      title: `Xoá cột “${column.name}”?`,
      body: "Mọi giá trị của cột này trong tất cả item cũng bị xoá. Không hoàn tác được.",
      confirm: "Xoá cột",
      danger: true,
    });
    if (!sure) return;
    run(() => deleteColumn(galleryId, column.id), `Đã xoá cột “${column.name}”.`);
  }

  function add(event: React.FormEvent) {
    event.preventDefault();
    if (!newName.trim()) return;
    const type = newType;
    run(() => addColumn(galleryId, newName, type), `Đã thêm cột “${newName.trim()}”.`, (result) => {
      setNewName("");
      // These do nothing until set up: go straight to setting them up.
      if (NEEDS_SETUP.has(type) && result.id) setSetup({ id: result.id, type });
    });
  }

  /** One line under a column on what it is set to: its formula, its key, its table. */
  function summaryOf(column: StructureColumn): { text: string; missing: boolean } | null {
    const config = schema.find((entry) => entry.id === column.id)?.config ?? {};
    if (column.type === "formula") {
      const doc = formulaOf(config);
      if (!doc) return null;
      const text = formulaToText(doc, (id) => names.get(id) ?? "?");
      return text === "…" ? { text: "Chưa có công thức", missing: true } : { text, missing: false };
    }
    if (column.type === "key") return { text: `VD: ${describeKey(parseKeyConfig(config))}`, missing: false };
    if (column.type === "category") {
      const ref = parseCategoryRefConfig(config);
      if (!ref.gallery_id) return { text: "Chưa chọn bảng Category", missing: true };
      return {
        text: `Từ bảng ${tableNames.get(ref.gallery_id) ?? "đã xoá"}${ref.multiple ? " · chọn nhiều" : ""}`,
        missing: !tableNames.has(ref.gallery_id),
      };
    }
    return null;
  }

  const setupLabel: Record<string, string> = { formula: "Công thức", key: "Quy tắc", category: "Thiết lập" };

  return (
    <div className={`flex flex-col gap-6 ${pending ? "opacity-70" : ""}`}>
      <label className="flex items-start gap-3 rounded-2xl bg-surface px-4 py-3 ring-1 ring-line">
        <input
          type="checkbox"
          checked={categoryTable}
          disabled={pending}
          onChange={(event) =>
            run(
              () => markCategoryTable(galleryId, event.target.checked),
              event.target.checked ? "Bảng này giờ là bảng Category." : "Bảng này không còn là bảng Category.",
            )
          }
          className="mt-1 size-4 accent-brand"
        />
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
            <Icon name="tag" className="size-4 text-brand" />
            Dùng làm bảng Category
          </span>
          <span className="block text-xs text-muted">
            Các bảng khác thêm cột kiểu <b>Category</b> để chọn từ các dòng ở đây — kèm tên, màu (cột Màu đầu tiên) và tối đa 2
            field. Sửa một category ở đây thì mọi bảng đang dùng nó đổi theo.
          </span>
        </span>
      </label>

      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface ring-1 ring-line">
        {columns.map((column) => {
          const summary = summaryOf(column);
          return (
            <li key={column.id} className="reveal-row flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-subtle/50">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-subtle text-muted" aria-hidden>
                <Icon name={TYPE_ICONS[column.type] ?? "tag"} className="size-4" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <input
                  // Re-mounted when the saved name changes, so a refused rename snaps back.
                  key={column.name}
                  defaultValue={column.name}
                  aria-label={`Tên cột ${column.name}`}
                  disabled={pending}
                  onBlur={(event) => rename(column, event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                    if (event.key === "Escape") {
                      event.currentTarget.value = column.name;
                      event.currentTarget.blur();
                    }
                  }}
                  className="input input-sm min-w-0"
                />
                {summary && (
                  <span
                    className={`truncate px-1 font-mono text-[11px] ${summary.missing ? "text-warn" : "text-faint"}`}
                    title={summary.text}
                  >
                    {summary.text}
                  </span>
                )}
              </div>
              <span
                className="hidden w-32 shrink-0 truncate text-[13px] text-muted sm:block"
                title={column.frozen ? "Giữ nguyên giá trị từ Notion, không sửa được" : undefined}
              >
                {column.typeLabel}
                {column.frozen && <span className="text-faint"> · cố định</span>}
              </span>
              {NEEDS_SETUP.has(column.type) && (
                <button
                  type="button"
                  onClick={() => setSetup({ id: column.id, type: column.type })}
                  disabled={pending}
                  className={`btn btn-sm shrink-0 ${summary?.missing ? "btn-primary" : "btn-ghost"}`}
                  title={`${setupLabel[column.type]} của cột`}
                >
                  <Icon name={column.type === "formula" ? "sparkle" : column.type === "key" ? "key" : "sliders"} />
                  <span className="hidden sm:inline">{setupLabel[column.type]}</span>
                </button>
              )}
              {column.type === "title" ? (
                <span className="size-8 shrink-0" aria-hidden />
              ) : (
                <button
                  type="button"
                  onClick={() => remove(column)}
                  disabled={pending}
                  aria-label={`Xoá cột ${column.name}`}
                  title="Xoá cột"
                  // Nine bins in a column read as nine things to do; each shows with its own row.
                  className="reveal-on-row btn btn-ghost btn-sm btn-icon size-8 shrink-0 text-muted hover:bg-danger-soft hover:text-danger"
                >
                  <Icon name="trash" />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <form onSubmit={add} className="flex flex-wrap items-center gap-2">
        <input
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          placeholder="Tên cột mới"
          aria-label="Tên cột mới"
          maxLength={100}
          className="input input-sm min-w-40 flex-1"
        />
        <select
          value={newType}
          onChange={(event) => setNewType(event.target.value)}
          aria-label="Kiểu cột mới"
          className="input input-sm w-40 shrink-0"
        >
          {types.map((entry) => (
            <option key={entry.type} value={entry.type}>
              {entry.label}
            </option>
          ))}
        </select>
        <button type="submit" disabled={pending || !newName.trim()} className="btn btn-primary btn-sm">
          <Icon name="plus" />
          Thêm cột
        </button>
      </form>

      {setupColumn && setup?.type === "formula" && (
        <FormulaDialog
          key={setupColumn.id}
          galleryId={galleryId}
          column={setupColumn}
          properties={schema}
          samples={samples}
          onClose={() => setSetup(null)}
        />
      )}
      {setupColumn && setup?.type === "key" && (
        <KeyRuleDialog key={setupColumn.id} galleryId={galleryId} column={setupColumn} onClose={() => setSetup(null)} />
      )}
      {setupColumn && setup?.type === "category" && (
        <CategorySetupDialog
          key={setupColumn.id}
          galleryId={galleryId}
          column={setupColumn}
          tables={categoryTables}
          onClose={() => setSetup(null)}
        />
      )}

      {/* Reference, not a step: folded until someone wants to know what a kind does. */}
      <details className="group/help text-xs text-faint">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-full py-1 pr-2 text-muted transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
          <Icon name="chevron-right" className="size-3.5 transition-transform group-open/help:rotate-90" />
          Các kiểu cột riêng của Hallery làm được gì
        </summary>
        <div className="mt-2 grid animate-swap-in gap-2 sm:grid-cols-2">
        <p>
          <b className="font-medium text-muted">Màu</b> — 20 màu sáng, màu tuỳ chọn, mix 2–3 màu trên một vòng tròn, hoặc cầu vồng.
        </p>
        <p>
          <b className="font-medium text-muted">Key tự tăng</b> — mã như <code>HD-20261102-001</code>: ký tự + ngày tạo + số, đếm lại theo
          ngày/tháng/năm nếu muốn.
        </p>
        <p>
          <b className="font-medium text-muted">Công thức</b> — gõ như Notion (<code>if(prop(&quot;Điểm&quot;) &gt; 8, …)</code>) hoặc
          ghép khối; tự tính lại khi item đổi.
        </p>
        <p>
          <b className="font-medium text-muted">Category</b> — chọn từ một bảng Category, hiện kèm tối đa 2 field của bảng đó.
        </p>
        <p className="sm:col-span-2">
          Lựa chọn của cột Chọn một / Chọn nhiều tự thêm khi bạn gõ giá trị mới trong form. Cột mới hiện trên card sau khi bạn xếp
          nó vào ở Bố cục card.
        </p>
        </div>
      </details>
    </div>
  );
}
