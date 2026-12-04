"use client";

import { useId, useMemo, useRef, useState, useTransition } from "react";
import { createCategory } from "@/app/galleries/[galleryId]/native-actions";
import { ColorChip, ColorSwatch } from "@/components/color-swatch";
import { Icon } from "@/components/icons";
import { toast } from "@/components/toaster";
import type { CategoryEntry } from "@/lib/category-ref";
import { fold } from "@/lib/gallery-query";
import { useDismiss } from "@/lib/use-dismiss";

/**
 * A Category field: the picked categories as pills tinted with their own colour; a click
 * opens the Category table's records, each with the (up to two) fields the column shows,
 * searchable by any of them. Typing a name that is not there adds it to the Category table.
 * The form receives one hidden input per picked id.
 */
export function CategoryPicker({
  name,
  label,
  options: initialOptions,
  multiple,
  initial,
  galleryId,
  propertyId,
  ready = true,
  size = "md",
  labelledBy,
}: {
  name: string;
  label: string;
  options: CategoryEntry[];
  multiple: boolean;
  /** Ids picked to begin with. */
  initial: string[];
  /** The gallery the field belongs to, and its column — where "Tạo" adds a category. */
  galleryId: string;
  propertyId: string;
  /** False while the column has no Category table yet. */
  ready?: boolean;
  size?: "sm" | "md";
  labelledBy?: string;
}) {
  const [options, setOptions] = useState(initialOptions);
  const [selected, setSelected] = useState<string[]>(() => [...new Set(initial.filter(Boolean))]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [creating, startCreate] = useTransition();
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  useDismiss(wrapRef, open, () => close());

  const byId = useMemo(() => new Map(options.map((option) => [option.id, option])), [options]);
  const typed = query.trim();
  const needle = fold(typed);
  const matches = options.filter(
    (option) =>
      !needle ||
      fold(option.name).includes(needle) ||
      option.fields.some((field) => fold(field.text).includes(needle)),
  );
  const canCreate = ready && typed !== "" && !options.some((option) => fold(option.name) === needle);
  const rows = matches.length + (canCreate ? 1 : 0);

  function close() {
    setOpen(false);
    setQuery("");
    setActive(0);
  }

  function openPicker() {
    setOpen(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function pick(id: string) {
    if (multiple) {
      setSelected((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
      setQuery("");
      setActive(0);
      inputRef.current?.focus();
    } else {
      setSelected((current) => (current[0] === id ? [] : [id]));
      close();
    }
  }

  function create() {
    const title = typed;
    startCreate(async () => {
      try {
        const result = await createCategory(galleryId, propertyId, title);
        if (result.error || !result.id) {
          toast(result.error ?? "Không tạo được category.", "error");
          return;
        }
        const entry: CategoryEntry = { id: result.id, name: title, color: null, fields: [] };
        setOptions((current) => [...current, entry]);
        toast(`Đã thêm “${title}” vào bảng Category.`);
        pick(result.id);
      } catch {
        toast("Không tạo được category. Thử lại sau giây lát.", "error");
      }
    });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => (rows ? (index + 1) % rows : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => (rows ? (index - 1 + rows) % rows : 0));
    } else if (event.key === "Enter") {
      // Never submit the form from here: Enter picks.
      event.preventDefault();
      if (active < matches.length) pick(matches[active].id);
      else if (canCreate && !creating) create();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      close();
    } else if (event.key === "Backspace" && !query && selected.length) {
      setSelected((current) => current.slice(0, -1));
    }
  }

  const chip = (id: string) => {
    const entry = byId.get(id);
    return (
      <span key={id} className="inline-flex max-w-full items-center">
        <ColorChip value={entry?.color ?? null} className={multiple ? "pr-1" : ""}>
          <span className="inline-flex items-center gap-0.5">
            <span className="truncate">{entry?.name ?? "Category đã xoá"}</span>
            {multiple && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setSelected((current) => current.filter((value) => value !== id));
                }}
                aria-label={`Bỏ ${entry?.name ?? "category"}`}
                className="rounded-full p-0.5 opacity-60 hover:bg-black/10 hover:opacity-100"
              >
                <Icon name="x" className="size-3" />
              </button>
            )}
          </span>
        </ColorChip>
      </span>
    );
  };

  return (
    <div ref={wrapRef} className="relative">
      {selected.map((id) => (
        <input key={id} type="hidden" name={name} value={id} />
      ))}
      {/* Nothing picked still says so: an empty submission must clear the field. */}
      {selected.length === 0 && <input type="hidden" name={name} value="" />}
      <div
        role="combobox"
        tabIndex={0}
        aria-expanded={open}
        aria-controls={listId}
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        onClick={() => (open ? close() : openPicker())}
        onKeyDown={(event) => {
          if (!open && (event.key === "Enter" || event.key === " " || event.key === "ArrowDown")) {
            event.preventDefault();
            openPicker();
          }
        }}
        className={`flex w-full cursor-pointer flex-wrap items-center gap-1 rounded-xl border border-line-strong bg-surface text-ink transition-[border-color,box-shadow] outline-none hover:border-faint focus-visible:border-brand focus-visible:ring-4 focus-visible:ring-brand/15 ${
          size === "sm" ? "min-h-8 rounded-lg px-1.5 py-1" : "min-h-10 px-2 py-1.5"
        } ${open ? "border-brand ring-4 ring-brand/15" : ""}`}
      >
        {selected.length === 0 && (
          <span className="px-1 text-[13px] text-faint">{ready ? "Chọn category" : "Cột chưa chọn bảng Category"}</span>
        )}
        {selected.map(chip)}
      </div>

      {open && (
        <div className="popover absolute inset-x-0 top-full z-40 mt-1.5 min-w-64 overflow-hidden p-1.5">
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder={ready ? "Tìm hoặc tạo category…" : "Tìm category…"}
            aria-label={`Tìm category của ${label}`}
            aria-controls={listId}
            className="input input-sm mb-1"
          />
          <ul id={listId} role="listbox" aria-multiselectable={multiple} className="max-h-64 overflow-y-auto">
            {matches.map((option, index) => {
              const chosen = selected.includes(option.id);
              return (
                <li key={option.id} role="option" aria-selected={chosen}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => pick(option.id)}
                    className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left ${index === active ? "bg-subtle" : ""}`}
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex min-w-0">
                        <ColorChip value={option.color}>{option.name}</ColorChip>
                      </span>
                      {option.fields.length > 0 && (
                        <span className="flex min-w-0 flex-wrap gap-x-2.5 gap-y-0.5 pl-1 text-[11px] text-muted">
                          {option.fields.map((field) => (
                            <span key={field.name} className="inline-flex min-w-0 items-center gap-1">
                              {field.color && <ColorSwatch value={field.color} size={10} title={null} />}
                              <span className="truncate">
                                <span className="text-faint">{field.name}:</span> {field.text || "—"}
                              </span>
                            </span>
                          ))}
                        </span>
                      )}
                    </span>
                    {chosen && <Icon name="check" className="mt-0.5 size-4 shrink-0 text-brand" />}
                  </button>
                </li>
              );
            })}
            {canCreate && (
              <li role="option" aria-selected={false}>
                <button
                  type="button"
                  disabled={creating}
                  onMouseEnter={() => setActive(matches.length)}
                  onClick={create}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-ink-soft ${
                    active === matches.length ? "bg-subtle" : ""
                  }`}
                >
                  <Icon name="plus" className="size-3.5 shrink-0 text-muted" />
                  {creating ? "Đang thêm…" : "Thêm vào bảng Category:"}
                  <b className="truncate font-medium text-ink">{typed}</b>
                </button>
              </li>
            )}
            {rows === 0 && (
              <li className="px-2 py-1.5 text-xs text-faint">
                {!ready
                  ? "Cột này chưa chọn bảng Category — vào Tuỳ chỉnh → Cấu trúc."
                  : options.length === 0
                    ? "Bảng Category còn trống — gõ tên để thêm."
                    : "Không có category nào khớp."}
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
