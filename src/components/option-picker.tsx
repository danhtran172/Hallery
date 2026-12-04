"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { pillColorClass } from "@/lib/pill-colors";
import { useDismiss } from "@/lib/use-dismiss";

/**
 * A select / multi-select / status field the way Notion draws one: the chosen options sit in
 * the field as coloured pills; a click opens a search box over the options, and typing a
 * name that is not there offers to create it. The form receives plain hidden inputs — one
 * per chosen name — so the save actions read it exactly as they read the old <select>.
 */
export function OptionPicker({
  name,
  label,
  options,
  colors,
  multiple,
  initial,
  allowCreate,
  size = "md",
  labelledBy,
}: {
  /** The form field the chosen names are submitted under. */
  name: string;
  label: string;
  options: string[];
  /** Option colour by name; new and unknown names draw grey. */
  colors?: Record<string, string>;
  multiple: boolean;
  initial: string[];
  /** Status options can only be chosen: Notion refuses a new one from a page write. */
  allowCreate: boolean;
  size?: "sm" | "md";
  labelledBy?: string;
}) {
  const [selected, setSelected] = useState<string[]>(() => [...new Set(initial.filter(Boolean))]);
  const [created, setCreated] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  useDismiss(wrapRef, open, () => close());

  // Names typed in this form count as options from then on, so they can be re-picked.
  const all = useMemo(() => [...new Set([...options, ...created, ...selected])], [options, created, selected]);
  const typed = query.trim();
  const matches = all.filter((option) => option.toLowerCase().includes(typed.toLowerCase()));
  // A multi-select name cannot hold a comma (Notion splits on it), so "a, b" makes two.
  const newNames = (multiple ? typed.split(",") : [typed]).map((part) => part.trim()).filter(Boolean);
  const canCreate =
    allowCreate && newNames.length > 0 && newNames.some((part) => !all.some((option) => option.toLowerCase() === part.toLowerCase()));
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

  function pick(option: string) {
    if (multiple) {
      setSelected((current) => (current.includes(option) ? current.filter((value) => value !== option) : [...current, option]));
      setQuery("");
      setActive(0);
      inputRef.current?.focus();
    } else {
      setSelected((current) => (current[0] === option ? [] : [option]));
      close();
    }
  }

  function create() {
    // Same name, other case: use the option that already exists, as Notion does.
    const names = newNames.map((part) => all.find((option) => option.toLowerCase() === part.toLowerCase()) ?? part);
    setCreated((current) => [...new Set([...current, ...names])]);
    if (multiple) {
      setSelected((current) => [...new Set([...current, ...names])]);
      setQuery("");
      setActive(0);
      inputRef.current?.focus();
    } else {
      setSelected([names[0]]);
      close();
    }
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
      if (active < matches.length) pick(matches[active]);
      else if (canCreate) create();
    } else if (event.key === "Escape") {
      // Close the picker only, not the popup or modal around it.
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      close();
    } else if (event.key === "Backspace" && !query && selected.length) {
      setSelected((current) => current.slice(0, -1));
    }
  }

  const pill = (value: string, removable: boolean) => (
    <span
      key={value}
      className={`inline-flex max-w-full items-center gap-0.5 rounded-full py-0.5 text-xs font-medium ${
        removable ? "pr-1 pl-2.5" : "px-2.5"
      } ${pillColorClass(colors?.[value])}`}
    >
      <span className="truncate">{value}</span>
      {removable && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            setSelected((current) => current.filter((entry) => entry !== value));
          }}
          aria-label={`Bỏ ${value}`}
          className="rounded-full p-0.5 opacity-60 hover:bg-black/10 hover:opacity-100"
        >
          <Icon name="x" className="size-3" />
        </button>
      )}
    </span>
  );

  return (
    <div ref={wrapRef} className="relative">
      {multiple ? (
        selected.map((value) => <input key={value} type="hidden" name={name} value={value} />)
      ) : (
        <input type="hidden" name={name} value={selected[0] ?? ""} />
      )}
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
        {selected.length === 0 && <span className="px-1 text-[13px] text-faint">Trống</span>}
        {selected.map((value) => pill(value, multiple))}
      </div>

      {open && (
        <div className="popover absolute inset-x-0 top-full z-40 mt-1.5 min-w-56 overflow-hidden p-1.5">
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder={allowCreate ? "Tìm hoặc tạo option…" : "Tìm option…"}
            aria-label={`Tìm option của ${label}`}
            aria-controls={listId}
            className="input input-sm mb-1"
          />
          <ul id={listId} role="listbox" aria-multiselectable={multiple} className="max-h-56 overflow-y-auto">
            {matches.map((option, index) => {
              const chosen = selected.includes(option);
              return (
                <li key={option} role="option" aria-selected={chosen}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => pick(option)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left ${
                      index === active ? "bg-subtle" : ""
                    }`}
                  >
                    <span className="min-w-0 flex-1">{pill(option, false)}</span>
                    {chosen && <Icon name="check" className="size-4 shrink-0 text-brand" />}
                  </button>
                </li>
              );
            })}
            {canCreate && (
              <li role="option" aria-selected={false}>
                <button
                  type="button"
                  onMouseEnter={() => setActive(matches.length)}
                  onClick={create}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-ink-soft ${
                    active === matches.length ? "bg-subtle" : ""
                  }`}
                >
                  <Icon name="plus" className="size-3.5 shrink-0 text-muted" />
                  Tạo
                  <span className="flex min-w-0 flex-wrap gap-1">{newNames.map((part) => pill(part, false))}</span>
                </button>
              </li>
            )}
            {rows === 0 && (
              <li className="px-2 py-1.5 text-xs text-faint">
                {all.length === 0 && !allowCreate
                  ? "Chưa có option nào."
                  : allowCreate
                    ? "Gõ tên để tạo option mới."
                    : "Không có option nào khớp."}
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
