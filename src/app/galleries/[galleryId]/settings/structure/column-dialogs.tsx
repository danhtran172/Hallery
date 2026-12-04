"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icons";
import { ModalFrame } from "@/components/modal-frame";
import { toast } from "@/components/toaster";
import {
  KEY_DATE_FORMATS,
  KEY_RESETS,
  formatKey,
  parseKeyConfig,
  type KeyConfig,
  type KeyDateFormat,
  type KeyPart,
  type KeyReset,
} from "@/lib/key-value";
import { MAX_CATEGORY_SHOWN, parseCategoryRefConfig } from "@/lib/category-ref";
import { saveCategoryConfig, saveKeyConfig } from "../../native-actions";
import { confirmDiscard } from "@/components/confirm-dialog";

/* ---------- Key rule ---------- */

const PART_LABELS: Record<KeyPart["kind"], string> = { text: "Ký tự cố định", date: "Ngày tạo", number: "Số tăng dần" };

/**
 * The rule of a key column, Lark style: a row of parts — fixed text, the creation date, the
 * counter — with a live example, the counter's start and digits, and when it starts over.
 */
export function KeyRuleDialog({
  galleryId,
  column,
  onClose,
}: {
  galleryId: string;
  column: { id: string; name: string; config: Record<string, unknown> };
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const saved = parseKeyConfig(column.config);
  const [config, setConfig] = useState<KeyConfig>(saved);
  const [renumber, setRenumber] = useState(false);
  const dirty = JSON.stringify(config) !== JSON.stringify(saved) || renumber;
  const resetChanged = config.reset !== saved.reset;
  // Today, then the next two records of the same day, to show how the counter runs.
  const now = new Date();
  const examples = [0, 1, 2].map((step) => formatKey(config, config.start + step, now));

  const setPart = (index: number, part: KeyPart) =>
    setConfig((current) => ({ ...current, parts: current.parts.map((entry, at) => (at === index ? part : entry)) }));
  const movePart = (index: number, by: -1 | 1) =>
    setConfig((current) => {
      const parts = [...current.parts];
      const target = index + by;
      if (target < 0 || target >= parts.length) return current;
      [parts[index], parts[target]] = [parts[target], parts[index]];
      return { ...current, parts };
    });
  const hasNumber = config.parts.some((part) => part.kind === "number");
  const hasDate = config.parts.some((part) => part.kind === "date");

  async function requestClose() {
    if (dirty && !(await confirmDiscard("Quy tắc Key vừa chỉnh sẽ mất."))) return;
    onClose();
  }

  function save() {
    startTransition(async () => {
      try {
        const result = await saveKeyConfig(galleryId, column.id, config, renumber);
        if (result.error) {
          toast(result.error, "error");
          return;
        }
        toast(renumber || resetChanged ? `Đã lưu và đánh số lại “${column.name}”.` : `Đã lưu quy tắc “${column.name}”.`);
        router.refresh();
        onClose();
      } catch {
        toast("Không lưu được quy tắc. Thử lại sau giây lát.", "error");
      }
    });
  }

  return (
    <ModalFrame title={`Quy tắc Key · ${column.name}`} subtitle="Mã tự sinh khi tạo item, giống Auto Number của Lark." onClose={requestClose} width="max-w-xl">
      <div className="flex flex-col gap-5">
        <div className="rounded-2xl bg-subtle px-4 py-3">
          <p className="text-[11px] font-medium tracking-wide text-faint uppercase">Ví dụ</p>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 font-mono">
            <span className="text-lg font-semibold text-ink">{examples[0] || "—"}</span>
            <span className="text-sm text-muted">{examples[1]}</span>
            <span className="text-sm text-faint">{examples[2]}</span>
          </div>
        </div>

        <section>
          <h3 className="field-label">Các phần, theo thứ tự</h3>
          <ol className="flex flex-col gap-2">
            {config.parts.map((part, index) => (
              <li key={index} className="flex flex-wrap items-center gap-2 rounded-xl bg-surface px-2.5 py-2 ring-1 ring-line">
                <span className="w-28 shrink-0 text-[13px] font-medium text-ink-soft">{PART_LABELS[part.kind]}</span>
                {part.kind === "text" && (
                  <input
                    value={part.text}
                    maxLength={20}
                    onChange={(event) => setPart(index, { kind: "text", text: event.target.value })}
                    placeholder="VD: HD-"
                    aria-label="Ký tự cố định"
                    className="input input-sm w-36 font-mono"
                  />
                )}
                {part.kind === "date" && (
                  <select
                    value={part.format}
                    onChange={(event) => setPart(index, { kind: "date", format: event.target.value as KeyDateFormat })}
                    aria-label="Định dạng ngày"
                    className="input input-sm w-44 font-mono"
                  >
                    {KEY_DATE_FORMATS.map((format) => (
                      <option key={format.value} value={format.value}>
                        {format.value} · {format.label}
                      </option>
                    ))}
                  </select>
                )}
                {part.kind === "number" && (
                  <label className="flex items-center gap-1.5 text-[13px] text-muted">
                    <input
                      type="number"
                      min={1}
                      max={9}
                      value={part.digits}
                      onChange={(event) => setPart(index, { kind: "number", digits: Math.min(9, Math.max(1, Number(event.target.value) || 1)) })}
                      aria-label="Số chữ số"
                      className="input input-sm w-16"
                    />
                    chữ số
                  </label>
                )}
                <span className="ml-auto flex items-center gap-0.5">
                  <button type="button" onClick={() => movePart(index, -1)} disabled={index === 0} aria-label="Đưa lên" className="btn btn-ghost btn-sm btn-icon size-7">
                    <Icon name="arrow-up" />
                  </button>
                  <button
                    type="button"
                    onClick={() => movePart(index, 1)}
                    disabled={index === config.parts.length - 1}
                    aria-label="Đưa xuống"
                    className="btn btn-ghost btn-sm btn-icon size-7"
                  >
                    <Icon name="arrow-down" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfig((current) => ({ ...current, parts: current.parts.filter((_, at) => at !== index) }))}
                    // The counter is what makes a key unique; it cannot go.
                    disabled={part.kind === "number"}
                    aria-label="Bỏ phần này"
                    title={part.kind === "number" ? "Key luôn cần số tăng dần" : "Bỏ phần này"}
                    className="btn btn-ghost btn-sm btn-icon size-7 text-muted hover:text-danger"
                  >
                    <Icon name="trash" />
                  </button>
                </span>
              </li>
            ))}
          </ol>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setConfig((current) => ({ ...current, parts: [...current.parts, { kind: "text", text: "-" }] }))}
              disabled={config.parts.length >= 8}
              className="btn btn-secondary btn-sm"
            >
              <Icon name="plus" /> Ký tự
            </button>
            <button
              type="button"
              onClick={() => setConfig((current) => ({ ...current, parts: [...current.parts, { kind: "date", format: "yyyyMMdd" }] }))}
              disabled={config.parts.length >= 8}
              className="btn btn-secondary btn-sm"
            >
              <Icon name="plus" /> Ngày tạo
            </button>
            {!hasNumber && (
              <button
                type="button"
                onClick={() => setConfig((current) => ({ ...current, parts: [...current.parts, { kind: "number", digits: 3 }] }))}
                className="btn btn-secondary btn-sm"
              >
                <Icon name="plus" /> Số tăng dần
              </button>
            )}
          </div>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col">
            <span className="field-label">Bắt đầu từ số</span>
            <input
              type="number"
              min={0}
              value={config.start}
              onChange={(event) => setConfig((current) => ({ ...current, start: Math.max(0, Math.round(Number(event.target.value) || 0)) }))}
              className="input input-sm"
            />
          </label>
          <label className="flex flex-col">
            <span className="field-label">Đếm lại từ đầu</span>
            <select
              value={config.reset}
              onChange={(event) => setConfig((current) => ({ ...current, reset: event.target.value as KeyReset }))}
              className="input input-sm"
            >
              {KEY_RESETS.map((reset) => (
                <option key={reset.value} value={reset.value}>
                  {reset.label}
                </option>
              ))}
            </select>
            {config.reset !== "none" && !hasDate && (
              <span className="field-hint">Nên thêm phần Ngày tạo, nếu không các key ở hai kỳ khác nhau sẽ trùng chữ.</span>
            )}
          </label>
        </section>

        <label className="flex items-start gap-2 text-sm text-ink-soft">
          <input type="checkbox" checked={renumber || resetChanged} disabled={resetChanged} onChange={(event) => setRenumber(event.target.checked)} className="mt-0.5 accent-brand" />
          <span>
            Đánh số lại toàn bộ item đã có, theo thứ tự tạo
            <span className="block text-xs text-faint">
              {resetChanged
                ? "Bắt buộc vì kỳ đếm lại đã đổi."
                : "Không chọn: item cũ giữ số, chỉ viết lại theo định dạng mới. Item mới tiếp tục sau số lớn nhất."}
            </span>
          </span>
        </label>

        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <button type="button" onClick={requestClose} className="btn btn-ghost">
            Huỷ
          </button>
          <button type="button" onClick={save} disabled={pending || !dirty} className="btn btn-primary">
            {pending ? "Đang lưu…" : "Lưu quy tắc"}
          </button>
        </div>
      </div>
    </ModalFrame>
  );
}

/* ---------- Category column ---------- */

export type CategoryTableChoice = {
  id: string;
  name: string;
  icon: string | null;
  columns: { id: string; name: string; type: string }[];
};

/**
 * Which Category table a Category column picks from, whether one or several per item, and the
 * (up to two) fields of that table the picker shows under each choice.
 */
export function CategorySetupDialog({
  galleryId,
  column,
  tables,
  onClose,
}: {
  galleryId: string;
  column: { id: string; name: string; config: Record<string, unknown> };
  tables: CategoryTableChoice[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const saved = parseCategoryRefConfig(column.config);
  const [tableId, setTableId] = useState(saved.gallery_id || tables[0]?.id || "");
  const [show, setShow] = useState<string[]>(saved.show);
  const [multiple, setMultiple] = useState(saved.multiple);
  const table = tables.find((entry) => entry.id === tableId);
  const dirty = tableId !== saved.gallery_id || multiple !== saved.multiple || show.join() !== saved.show.join();

  function toggleShown(id: string) {
    setShow((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : current.length >= MAX_CATEGORY_SHOWN ? current : [...current, id],
    );
  }

  function save() {
    startTransition(async () => {
      try {
        const result = await saveCategoryConfig(galleryId, column.id, { gallery_id: tableId, show, multiple });
        if (result.error) {
          toast(result.error, "error");
          return;
        }
        toast(`Đã thiết lập cột “${column.name}”.`);
        router.refresh();
        onClose();
      } catch {
        toast("Không lưu được. Thử lại sau giây lát.", "error");
      }
    });
  }

  return (
    <ModalFrame
      title={`Cột Category · ${column.name}`}
      subtitle="Chọn từ các dòng của một bảng Category — tên, màu và tối đa 2 field của bảng đó."
      onClose={async () => {
        if (!dirty || (await confirmDiscard("Thiết lập cột Category vừa chỉnh sẽ mất."))) onClose();
      }}
      width="max-w-xl"
    >
      {tables.length === 0 ? (
        <div className="flex flex-col gap-3 text-sm text-muted">
          <p>
            Workspace này chưa có bảng Category nào. Tạo một database mới loại <b className="text-ink-soft">Bảng Category</b> (nút + ở
            thanh view), hoặc mở một gallery lưu trên Hallery → Tuỳ chỉnh → Cấu trúc → bật “Dùng làm bảng Category”.
          </p>
          <button type="button" onClick={onClose} className="btn btn-secondary btn-sm self-start">
            Đã hiểu
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <section>
            <h3 className="field-label">Bảng Category</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {tables.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={entry.id === tableId}
                  onClick={() => {
                    if (entry.id === tableId) return;
                    setTableId(entry.id);
                    setShow([]);
                  }}
                  className={`flex items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm ring-1 transition-colors ${
                    entry.id === tableId ? "bg-brand-soft text-brand-ink ring-brand" : "bg-surface text-ink-soft ring-line hover:ring-line-strong"
                  }`}
                >
                  <span className="text-base leading-none">{entry.icon || "🏷️"}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{entry.name}</span>
                  {entry.id === tableId && <Icon name="check" className="size-4" />}
                </button>
              ))}
            </div>
          </section>

          <section>
            <h3 className="field-label">
              Hiện thêm khi chọn <span className="font-normal text-faint">(tối đa {MAX_CATEGORY_SHOWN})</span>
            </h3>
            {table && table.columns.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {table.columns.map((entry) => {
                  const on = show.includes(entry.id);
                  const order = show.indexOf(entry.id);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleShown(entry.id)}
                      disabled={!on && show.length >= MAX_CATEGORY_SHOWN}
                      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] ring-1 transition-colors disabled:opacity-40 ${
                        on ? "bg-ink text-surface ring-ink" : "bg-surface text-ink-soft ring-line hover:ring-line-strong"
                      }`}
                    >
                      {on && <span className="grid size-4 place-items-center rounded-full bg-surface/25 text-[10px] font-semibold">{order + 1}</span>}
                      {entry.name}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-faint">Bảng này chỉ có cột tên.</p>
            )}
            <p className="field-hint">Tên và màu (cột Màu đầu tiên) của category luôn hiện. Field chọn ở đây hiện dưới mỗi lựa chọn và trong Card Detail.</p>
          </section>

          <label className="flex items-start gap-2 text-sm text-ink-soft">
            <input type="checkbox" checked={multiple} onChange={(event) => setMultiple(event.target.checked)} className="mt-0.5 accent-brand" />
            <span>
              Cho chọn nhiều category
              <span className="block text-xs text-faint">Tắt: mỗi item một category — item đang có nhiều sẽ chỉ giữ cái đầu khi hiển thị.</span>
            </span>
          </label>

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <button type="button" onClick={onClose} className="btn btn-ghost">
              Huỷ
            </button>
            <button type="button" onClick={save} disabled={pending || !tableId || (!dirty && Boolean(saved.gallery_id))} className="btn btn-primary">
              {pending ? "Đang lưu…" : "Lưu"}
            </button>
          </div>
        </div>
      )}
    </ModalFrame>
  );
}
