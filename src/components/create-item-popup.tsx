"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createItem, type CreateItemState } from "@/app/galleries/[galleryId]/create-item-actions";
import { ImagePicker } from "@/components/image-picker";
import { OptionPicker } from "@/components/option-picker";
import { ColorPicker } from "@/components/color-picker";
import { CategoryPicker } from "@/components/category-picker";
import type { CategoryFieldData } from "@/lib/item-fields";
import { createFieldName } from "@/lib/create-form";
import { Icon } from "@/components/icons";
import { settingsHref } from "@/components/settings-header";
import { useDismiss } from "@/lib/use-dismiss";

export type CreateFormField = {
  propertyId: string;
  name: string;
  /** What the reader sees: the Hallery rename when there is one. */
  label: string;
  type: string;
  /** Choices for select-like fields. */
  options?: string[];
  /** Each option's colour by name, for the pills. */
  optionColors?: Record<string, string>;
  /** A Category column's choices. */
  category?: CategoryFieldData;
  required: boolean;
  /** Already resolved from the field's default mode, so the input just uses it. */
  initialValue: string;
};

/**
 * Quick-entry form for adding an item, opened from the gallery.
 *
 * A popup rather than a page: adding an item is meant to be a detour of a few seconds, and
 * landing back on the grid with the new card already there is the point. Only fields the
 * gallery's form layout names appear, in the columns it arranged them into.
 */
export function CreateItemPopup({
  galleryId,
  fields,
  columns,
  cover,
  native = false,
}: {
  galleryId: string;
  fields: CreateFormField[];
  columns: 1 | 2;
  /** Present when the form's layout includes a cover; null when it does not. */
  cover: { ratio: string; round: boolean; target: string; targetLabel: string } | null;
  /** Kept in Hallery: the new item goes into Hallery's own table, not Notion. */
  native?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // The form exists from its first opening and then stays, hidden, when the popup closes: a
  // press outside or Escape used to throw away everything typed so far. Only "Huỷ" and a
  // finished add start it afresh (a new `formKey`).
  const [mounted, setMounted] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [draft, setDraft] = useState(false);
  // Adding a run of items: the popup stays open on a fresh form after each one.
  const [keepAdding, setKeepAdding] = useState(false);
  const keepAddingRef = useRef(keepAdding);
  useEffect(() => {
    keepAddingRef.current = keepAdding;
  });
  const [created, setCreated] = useState<string | null>(null);
  const router = useRouter();
  const action = createItem.bind(null, galleryId);
  const [state, formAction, pending] = useActionState<CreateItemState, FormData>(action, { error: null });
  const [, startTransition] = useTransition();
  const wrapRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const wasPending = useRef(false);
  /** Set when the form should take the focus as it appears: opened by key, or adding a run. */
  const byKeyboard = useRef(false);
  useDismiss(wrapRef, open, () => setOpen(false));

  const openForm = () => {
    setMounted(true);
    setOpen(true);
  };
  const discard = () => {
    setOpen(false);
    setDraft(false);
    setFormKey((key) => key + 1);
  };

  // Once the write lands: start the form over at once — left filled in while the grid
  // refreshed, it invited a second Enter and a duplicate item — and refresh so the new card
  // is on the grid behind. The card can sit past the loaded batch or outside the current
  // filter, so the notice links straight to it.
  useEffect(() => {
    if (wasPending.current && !pending && !state.error) {
      if (!keepAddingRef.current) setOpen(false);
      else byKeyboard.current = true;
      setDraft(false);
      setFormKey((key) => key + 1);
      setCreated(state.createdPageId ?? null);
      router.refresh();
      const timer = window.setTimeout(() => setCreated(null), 8000);
      wasPending.current = pending;
      return () => window.clearTimeout(timer);
    }
    wasPending.current = pending;
  }, [pending, state.error, state.createdPageId, router]);

  // The refresh brings the form's new defaults ("như lần nhập trước" now means the item just
  // added). A form nobody has typed into yet takes them; one already being filled is left be.
  const defaults = fields.map((field) => field.initialValue).join("\u0001");
  const [seenDefaults, setSeenDefaults] = useState(defaults);
  if (seenDefaults !== defaults) {
    setSeenDefaults(defaults);
    if (!draft) setFormKey((key) => key + 1);
  }

  // N adds an item, as "/" searches — unless the reader is typing or a dialog is open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "n" || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      if (document.querySelector("[aria-modal=true]")) return;
      event.preventDefault();
      byKeyboard.current = true;
      setMounted(true);
      setOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Opened from the keyboard, the form takes the keyboard: its first field, even when a
  // picture slot comes before it (a click leaves the focus alone, so a phone's keyboard does
  // not cover the picture slot). The same after each add in a run of them: the fresh form
  // is ready to type into.
  useEffect(() => {
    if (!open) {
      byKeyboard.current = false;
      return;
    }
    if (!byKeyboard.current) return;
    // Once for a keyboard opening; through the whole run while "Thêm tiếp" is on, since the
    // form is rebuilt after each add and again when its new defaults arrive.
    if (!keepAddingRef.current) byKeyboard.current = false;
    dialogRef.current
      ?.querySelector<HTMLElement>("form input:not([type=hidden]):not([type=file]):not([type=checkbox]), form textarea")
      ?.focus();
  }, [open, formKey]);

  /**
   * Submitted by hand rather than through `action`: React resets a form after an action
   * runs, which wiped every typed value — and the picked image — whenever the server
   * answered with an error such as a missing required field.
   */
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openForm())}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={draft && !open ? "Thêm item (N) — còn bản nháp đang nhập dở" : "Thêm item (N)"}
        className="btn btn-primary relative"
      >
        <Icon name="plus" />
        Thêm item
        {draft && !open && (
          <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-warn ring-2 ring-surface" />
        )}
      </button>
      {created && !open && (
        <div
          role="status"
          className="absolute top-full right-0 z-30 mt-2 flex animate-rise-in items-center gap-3 rounded-2xl bg-ink py-2 pr-2 pl-3.5 text-sm whitespace-nowrap text-surface shadow-pop"
        >
          <Icon name="check" className="size-4" />
          {native ? "Đã thêm" : "Đã thêm vào Notion"}
          <Link
            href={`/galleries/${galleryId}/items/${created}`}
            scroll={false}
            onClick={() => setCreated(null)}
            className="rounded-full bg-surface/15 px-3 py-1 text-xs font-medium hover:bg-surface/25"
          >
            Mở item
          </Link>
        </div>
      )}

      {mounted && (
        <div
          ref={dialogRef}
          role="dialog"
          aria-label="Thêm item"
          hidden={!open}
          className="popover fixed inset-x-3 top-16 z-40 max-h-[calc(100dvh-5rem)] overflow-y-auto p-5 sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-2 sm:w-[30rem]"
        >
          <div className="mb-4 flex items-center justify-between gap-2">
            <p className="display flex items-center gap-2.5 text-lg text-ink">
              Thêm item
              {created && (
                <Link
                  href={`/galleries/${galleryId}/items/${created}`}
                  scroll={false}
                  onClick={() => setCreated(null)}
                  className="inline-flex animate-swap-in items-center gap-1 rounded-full bg-brand-soft px-2.5 py-0.5 font-sans text-xs font-medium tracking-normal text-brand-ink hover:underline"
                >
                  <Icon name="check" className="size-3.5" />
                  Đã thêm · mở item
                </Link>
              )}
            </p>
            <Link
              href={settingsHref(galleryId, "card", undefined, undefined, { mode: "form" })}
              className="text-xs text-muted hover:text-ink"
            >
              Sửa form
            </Link>
          </div>
          {fields.length === 0 && !cover ? (
            <div className="flex flex-col gap-3 text-sm text-muted">
              <p>Form chưa có field nào.</p>
              <Link href={settingsHref(galleryId, "card", undefined, undefined, { mode: "form" })} className="btn btn-secondary btn-sm self-start">
                Chọn field cho form
              </Link>
            </div>
          ) : (
            <form
              key={formKey}
              onSubmit={submit}
              onInput={() => setDraft(true)}
              onChange={() => setDraft(true)}
              onKeyDown={(event) => {
                // Ctrl+Enter adds from anywhere in the form, a textarea included.
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  event.currentTarget.requestSubmit();
                }
              }}
              className="flex flex-col gap-3.5"
            >
              {cover && (
                <div>
                  {/* The create form's targets are all places an upload can live. */}
                  <ImagePicker
                    slot={{ target: cover.target, acceptsUpload: true, targetLabel: cover.targetLabel }}
                    ratio={cover.ratio}
                    round={cover.round}
                    active={open}
                  />
                  <p className="mt-1 text-[11px] text-faint">Lưu vào: {cover.targetLabel}</p>
                </div>
              )}

              <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                {fields.map((field, index) => (
                  <FormField key={field.propertyId} field={field} galleryId={galleryId} autoFocus={index === 0 && !cover} />
                ))}
              </div>

              {state.error && (
                <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger">
                  {state.error}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button type="submit" disabled={pending} title="Ctrl + Enter" className="btn btn-primary">
                  {pending ? "Đang thêm…" : native ? "Thêm item" : "Thêm vào Notion"}
                </button>
                <button
                  type="button"
                  onClick={discard}
                  disabled={pending}
                  title="Đóng và bỏ những gì đang nhập. Bấm ra ngoài để đóng mà vẫn giữ."
                  className="btn btn-ghost"
                >
                  Huỷ
                </button>
                <label
                  className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-muted select-none"
                  title="Sau khi thêm, giữ form mở để nhập item kế tiếp"
                >
                  <input
                    type="checkbox"
                    checked={keepAdding}
                    // Its own setting, not part of the item being typed: it must not mark a draft.
                    onChange={(event) => {
                      event.stopPropagation();
                      setKeepAdding(event.target.checked);
                    }}
                    onInput={(event) => event.stopPropagation()}
                    className="accent-brand"
                  />
                  Thêm tiếp
                </label>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

function FormField({ field, galleryId, autoFocus }: { field: CreateFormField; galleryId: string; autoFocus?: boolean }) {
  const name = createFieldName(field.type, field.propertyId);
  const id = `create-${field.propertyId}`;
  const label = (
    <label htmlFor={id} className="field-label">
      {field.label}
      {field.required && <span className="ml-0.5 text-danger">*</span>}
    </label>
  );

  if (field.type === "checkbox") {
    return (
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" name={name} defaultChecked={field.initialValue === "true"} className="size-4 accent-brand" />
        {field.label}
      </label>
    );
  }

  if (field.type === "select" || field.type === "status" || field.type === "multi_select") {
    const labelId = `${id}-label`;
    return (
      <div>
        <span id={labelId} className="field-label">
          {field.label}
          {field.required && <span className="ml-0.5 text-danger">*</span>}
        </span>
        <OptionPicker
          name={name}
          label={field.label}
          labelledBy={labelId}
          options={field.options ?? []}
          colors={field.optionColors}
          multiple={field.type === "multi_select"}
          initial={field.type === "multi_select" ? field.initialValue.split(",").map((v) => v.trim()) : [field.initialValue]}
          allowCreate={field.type !== "status"}
          size="sm"
        />
      </div>
    );
  }

  if (field.type === "color" || field.type === "category") {
    const labelId = `${id}-label`;
    return (
      <div>
        <span id={labelId} className="field-label">
          {field.label}
          {field.required && <span className="ml-0.5 text-danger">*</span>}
        </span>
        {field.type === "color" ? (
          <ColorPicker name={name} label={field.label} labelledBy={labelId} initial={field.initialValue} size="sm" />
        ) : (
          <CategoryPicker
            name={name}
            label={field.label}
            labelledBy={labelId}
            options={field.category?.options ?? []}
            multiple={field.category?.multiple ?? false}
            ready={field.category?.ready ?? false}
            // A remembered or default value is ids, comma separated.
            initial={field.initialValue.split(",").map((part) => part.trim())}
            galleryId={galleryId}
            propertyId={field.propertyId}
            size="sm"
          />
        )}
      </div>
    );
  }

  if (field.type === "rich_text") {
    return (
      <div>
        {label}
        <textarea
          id={id}
          name={name}
          defaultValue={field.initialValue}
          required={field.required}
          rows={2}
          className="input text-xs"
        />
      </div>
    );
  }

  const inputType =
    field.type === "number"
      ? "number"
      : field.type === "date"
        ? "date"
        : field.type === "email"
          ? "email"
          : field.type === "url"
            ? "url"
            : field.type === "phone_number"
              ? "tel"
              : "text";

  return (
    <div>
      {label}
      <input
        id={id}
        type={inputType}
        name={name}
        defaultValue={field.initialValue}
        // step="any" so 3.5 is a number, not a validation error.
        {...(inputType === "number" ? { step: "any", inputMode: "decimal" as const } : {})}
        // The server enforces this too; here it just stops the trip being wasted.
        required={field.required}
        autoFocus={autoFocus}
        className="input input-sm"
      />
    </div>
  );
}
