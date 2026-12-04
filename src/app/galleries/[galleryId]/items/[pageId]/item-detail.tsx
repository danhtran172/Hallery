"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/icons";
import { useDetailActionsSlot } from "@/components/item-detail-modal";
import { ImagePicker, type ImageSlot } from "@/components/image-picker";
import { setUnsaved } from "@/lib/unsaved-guard";
import { PropertyValue } from "@/components/property-value";
import { getEditableValue } from "@/lib/notion-schema";
import { formatDuration } from "@/lib/display-config";
import type { FieldData } from "@/lib/item-fields";
import { ratioValue, type CardEligibleProperty, type ResolvedCardLayout, type ResolvedGrid } from "@/lib/card-layout";
import { DATE_END_SUFFIX, FORM_FIELD_MANIFEST } from "@/lib/notion-write";
import type { RenderContext } from "@/lib/property-render";
import { useRouter } from "next/navigation";
import { toast } from "@/components/toaster";
import { confirmDialog } from "@/components/confirm-dialog";
import { deleteItem, saveItem, type SaveItemState } from "./actions";
import { InlineFieldForm } from "./inline-field-form";
import { ItemImageSets, type ImageSetData } from "@/components/item-image-sets";
import { OptionPicker } from "@/components/option-picker";
import { ColorPicker } from "@/components/color-picker";
import { CategoryPicker } from "@/components/category-picker";
import { colorToText, parseColorValue } from "@/lib/color-value";
import { parseCategoryEntries } from "@/lib/category-ref";

/** The detail carries no cover, so only its single frame is ever drawn. */
type DetailLayout = ResolvedCardLayout<CardEligibleProperty>;

export type { FieldData };

const labelOf = (field: FieldData) => field.displayConfig.nameOverride?.trim() || field.name;

const canEditInline = (field: FieldData) => field.editable && !field.readonly;

/** Which field is open for editing in place, and how to open or draw one. */
type InlineEdit = {
  activeId: string | null;
  start: (field: FieldData) => void;
  render: (field: FieldData) => ReactNode;
};

/**
 * A double-click on a value opens it for editing, unless it landed on a link or button
 * inside the value — a relation link or a Notion button keeps its own click.
 */
function inlineDoubleClick(start: () => void) {
  return (event: React.MouseEvent) => {
    if (event.target instanceof Element && event.target.closest("a, button")) return;
    // The double-click also selected a word; it would stay highlighted behind the input.
    window.getSelection()?.removeAllRanges();
    start();
  };
}

/** The hover pencil QuestLog puts beside a label: the same as a double-click, for touch too. */
function InlineEditButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Sửa ${label}`}
      title={`Sửa ${label} (hoặc nhấp đúp)`}
      onClick={onClick}
      className="inline-grid size-5 shrink-0 place-items-center rounded-md text-faint opacity-0 transition-[opacity,color] group-hover/inline:opacity-100 hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-brand pointer-coarse:opacity-70"
    >
      <Icon name="pencil" className="size-3.5" />
    </button>
  );
}

export function ItemDetail({
  galleryId,
  pageId,
  title,
  icon,
  headingClassName = "",
  titleField,
  fields,
  layout,
  coverUrl,
  coverRatio,
  coverRound,
  notionUrl,
  native = false,
  renderContext,
  image,
  imageSets = [],
}: {
  galleryId: string;
  pageId: string;
  /** The heading as shown; a double-click on it edits `titleField`. */
  title: string;
  icon: ReactNode;
  headingClassName?: string;
  /** The page title, editable alongside the rest. */
  titleField: FieldData | null;
  fields: FieldData[];
  layout: DetailLayout;
  coverUrl: string | null;
  coverRatio: string;
  coverRound: boolean;
  /** Null for a native record, which has no Notion page. */
  notionUrl: string | null;
  /** Kept in Hallery's own tables: saves say so, and the record can be deleted here. */
  native?: boolean;
  renderContext: RenderContext;
  /** Where the picture is read from, when the edit form can change it. */
  image: ImageSlot | null;
  /** The gallery's Hallery-only image properties, with this item's pictures. */
  imageSets?: ImageSetData[];
}) {
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  // A fresh form per edit session, so "Huỷ" really discards what was typed.
  const [session, setSession] = useState(0);
  const action = saveItem.bind(null, galleryId, pageId);
  const [state, formAction, pending] = useActionState<SaveItemState, FormData>(action, { error: null });
  const [, startTransition] = useTransition();
  const [deleting, setDeleting] = useState(false);
  const router = useRouter();
  // In the popup the actions sit in its top bar, sized to its close button.
  const inPopup = useDetailActionsSlot();

  /**
   * Leaves the item first, then deletes it. Once it is gone its own address is a 404, and
   * the server's answer to the delete re-renders whatever is on screen — deleting while
   * still on the item left the reader on "Không tìm thấy" instead of back in the gallery.
   * From the popup, leaving is going back: the gallery exactly as it was, filters and all.
   */
  async function remove() {
    const sure = await confirmDialog({
      title: `Xoá “${title}”?`,
      body: "Item sẽ biến khỏi gallery. Không hoàn tác được từ Hallery.",
      confirm: "Xoá item",
      danger: true,
    });
    if (!sure) return;
    setDeleting(true);
    setUnsaved(false);
    if (inPopup) router.back();
    else router.push(`/galleries/${galleryId}`);
    for (let tries = 0; tries < 80 && window.location.pathname.includes("/items/"); tries++) {
      await new Promise((resolve) => window.setTimeout(resolve, 25));
    }
    const result = await deleteItem(galleryId, pageId).catch(() => ({ error: "Không xoá được item. Thử lại sau giây lát." }));
    if (result.error) toast(`${result.error} “${title}” vẫn còn trong gallery.`, "error");
    else toast(`Đã xoá “${title}”.`);
    router.refresh();
  }

  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !pending && !state.error) {
      setEditing(false);
      setDirty(false);
    }
    wasPending.current = pending;
  }, [pending, state.error]);

  // A refused save is reported at the foot of the form, which may be far below the popup's
  // top bar where "Lưu" was pressed: bring the reason into view.
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (state.error) errorRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [state]);

  // Closing the popup or stepping to another item while edits are pending asks first.
  useEffect(() => {
    setUnsaved(editing && dirty);
    return () => setUnsaved(false);
  }, [editing, dirty]);

  // One field at a time edited in place; "title" stands for the heading.
  const [inlineId, setInlineId] = useState<string | null>(null);
  const [inlineSavedAt, setInlineSavedAt] = useState<number | null>(null);
  const savedAt = Math.max(state.savedAt ?? 0, inlineSavedAt ?? 0);
  const startInline = (id: string) => {
    // A field still saving keeps its place; the next one opens once it lands.
    if (editing || inlineId) return;
    setInlineId(id);
  };
  const inlineForm = (children: ReactNode, multiline = false) => (
    <InlineFieldForm
      galleryId={galleryId}
      pageId={pageId}
      onClose={() => setInlineId(null)}
      onSaved={() => {
        setInlineId(null);
        setInlineSavedAt(Date.now());
      }}
      multiline={multiline}
    >
      {children}
    </InlineFieldForm>
  );
  const inline: InlineEdit = {
    activeId: inlineId,
    start: (field) => startInline(field.propertyId),
    render: (field) =>
      inlineForm(<EditField field={field} renderContext={renderContext} />, field.type === "rich_text"),
  };

  const startEditing = () => {
    setInlineId(null);
    setSession((value) => value + 1);
    setDirty(false);
    setEditing(true);
  };
  const cancel = () => {
    setEditing(false);
    setDirty(false);
  };

  /**
   * Submitted by hand rather than through `action`: React resets a form after its action
   * runs, so a save the server refused used to wipe everything that had been typed.
   */
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  const size = inPopup ? "btn-sm" : "";
  const actions = (
    <div className={inPopup ? "flex min-w-0 items-center gap-1" : "flex flex-wrap items-center gap-2"}>
      {!editing && savedAt > 0 && !state.error && (
        <span className={`${inPopup ? "mr-1 hidden sm:flex" : "order-last flex"} items-center gap-1 text-xs text-brand-ink`}>
          <Icon name="check" className="size-3.5" />
          {native ? "Đã lưu" : "Đã lưu vào Notion"}
        </span>
      )}
      {editing ? (
        <>
          <button type="submit" form={`item-edit-${pageId}`} disabled={pending} className={`btn btn-primary ${size}`}>
            <Icon name="check" />
            {pending ? "Đang lưu…" : "Lưu thay đổi"}
          </button>
          <button type="button" onClick={cancel} disabled={pending} className={`btn btn-secondary ${size}`}>
            Huỷ
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={startEditing}
          // The popup presses this for the E key.
          data-item-edit
          title={inPopup ? "Sửa mọi field (E) — hoặc nhấp đúp một giá trị để sửa riêng nó" : "Sửa mọi field"}
          className={`btn btn-primary ${size}`}
        >
          <Icon name="pencil" />
          Sửa
        </button>
      )}
      {native && !editing && (
        <button
          type="button"
          onClick={remove}
          disabled={deleting}
          aria-label="Xoá item"
          title="Xoá item"
          className={`btn btn-ghost ${size} text-danger`}
        >
          <Icon name="trash" />
          <span className={inPopup ? "hidden sm:inline" : undefined}>{deleting ? "Đang xoá…" : "Xoá"}</span>
        </button>
      )}
      {notionUrl && (
        <a
          href={notionUrl}
          target="_blank"
          rel="noreferrer"
          aria-label="Mở trong Notion"
          title="Mở trong Notion"
          className={`btn btn-ghost ${size}`}
        >
          <span className={inPopup ? "hidden sm:inline" : undefined}>Mở trong Notion</span>
          <Icon name="external" />
        </a>
      )}
    </div>
  );

  const titleEditable = titleField && canEditInline(titleField) && !editing;
  const heading =
    titleField && inlineId === "title" ? (
      <div className={headingClassName}>
        {inlineForm(
          <>
            <input type="hidden" name={FORM_FIELD_MANIFEST} value={fieldNameOf(titleField)} />
            <input
              name={fieldNameOf(titleField)}
              aria-label="Tiêu đề"
              defaultValue={String(getEditableValue(titleField.value))}
              className="input display h-12 text-2xl"
            />
            <RichTextWarning value={titleField.value} />
          </>,
        )}
      </div>
    ) : (
      <div
        className={`group/inline flex items-center gap-3 ${headingClassName}`}
        onDoubleClick={titleEditable ? inlineDoubleClick(() => startInline("title")) : undefined}
      >
        {icon}
        <h1 className="display min-w-0 text-3xl break-words text-ink">{title}</h1>
        {titleEditable && <InlineEditButton label="tiêu đề" onClick={() => startInline("title")} />}
      </div>
    );

  return (
    <div className="flex flex-col gap-5">
      {heading}
      {inPopup ? inPopup.slot && createPortal(actions, inPopup.slot) : actions}

      {editing ? (
        <form
          key={session}
          id={`item-edit-${pageId}`}
          onSubmit={submit}
          onChange={() => setDirty(true)}
          className="flex flex-col gap-5"
        >
          {titleField && (
            <div>
              <input type="hidden" name={FORM_FIELD_MANIFEST} value={fieldNameOf(titleField)} />
              <label className="field-label" htmlFor={`title-${pageId}`}>
                Tiêu đề
              </label>
              <input
                id={`title-${pageId}`}
                name={fieldNameOf(titleField)}
                defaultValue={String(getEditableValue(titleField.value))}
                className="input h-10 text-base font-medium"
              />
              <RichTextWarning value={titleField.value} />
            </div>
          )}
          <DetailLayoutRenderer
            fields={fields}
            layout={layout}
            coverUrl={coverUrl}
            coverRatio={coverRatio}
            coverRound={coverRound}
            renderContext={renderContext}
            editing
            image={image}
          />
          <ItemImageSets galleryId={galleryId} pageId={pageId} sets={imageSets} editing />
          {state.error && (
            <p ref={errorRef} role="alert" className="animate-swap-in rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
              {state.error}
            </p>
          )}
          {/* The popup keeps Lưu / Huỷ in its top bar, always in view; a second pair at the
              foot of the form was the same two buttons twice. A full page has no such bar. */}
          {!inPopup && (
            <div className="flex gap-2">
              <button type="submit" disabled={pending} className="btn btn-primary">
                <Icon name="check" />
                {pending ? "Đang lưu…" : "Lưu thay đổi"}
              </button>
              <button type="button" onClick={cancel} disabled={pending} className="btn btn-secondary">
                Huỷ
              </button>
            </div>
          )}
        </form>
      ) : (
        <DetailLayoutRenderer
          fields={fields}
          layout={layout}
          coverUrl={coverUrl}
          coverRatio={coverRatio}
          coverRound={coverRound}
          renderContext={renderContext}
          editing={false}
          inline={inline}
        />
      )}
      {!editing && <ItemImageSets galleryId={galleryId} pageId={pageId} sets={imageSets} editing={false} />}
    </div>
  );
}

/**
 * Shared renderer for Card Detail and inline edit mode.
 *
 * Lays the cover out the way the card does — above, beside, or absent — so the detail is
 * the same arrangement at page size rather than a second design.
 */
export function DetailLayoutRenderer({
  fields,
  layout,
  coverUrl,
  coverRatio,
  coverRound,
  renderContext,
  editing,
  image,
  inline,
}: {
  fields: FieldData[];
  layout: DetailLayout;
  coverUrl: string | null;
  coverRatio: string;
  coverRound: boolean;
  renderContext: RenderContext;
  editing: boolean;
  /** Where a new picture goes; when editing, the cover becomes a picker for it. */
  image?: ImageSlot | null;
  /** Lets a read-only detail edit one field in place on a double-click. */
  inline?: InlineEdit;
}) {
  const fieldsById = new Map(fields.map((field) => [field.propertyId, field]));
  const hasFields = Object.values(layout.regions).some((grid) =>
    grid.boxes.some((box) => box.fields.some((f) => !f.isTitle && f.property)),
  );

  if (!hasFields && layout.cover === "none") {
    return (
      <div className="empty-state flex flex-col items-center gap-3">
        <p>Chưa có property nào trong bố cục Card Detail.</p>
        <Link
          href={`/galleries/${renderContext.galleryId}/settings/card?mode=detail`}
          className="btn btn-secondary btn-sm"
        >
          <Icon name="layout" />
          Chọn field cho Card Detail
        </Link>
      </div>
    );
  }

  // A picture above the text takes the full width — but a tall one would then run far past
  // the screen, so its height is held to about two thirds of it and the width follows.
  const coverWidth = layout.sideBySide ? `${layout.ratio[0]}%` : `min(100%, calc(68vh * ${ratioValue(coverRatio)}))`;
  const cover =
    layout.cover === "none" ? null : editing && image ? (
      <ImagePicker
        slot={image}
        ratio={coverRatio}
        round={coverRound}
        currentUrl={coverUrl}
        className={`max-w-full shrink-0 self-start ${layout.sideBySide ? "" : "mx-auto sm:self-center"}`}
        style={{ width: coverWidth }}
      />
    ) : (
      <div
        // self-start matters: a flex child stretches to the row by default, and that
        // definite height overrides aspect-ratio, squashing the crop out of shape.
        className={`max-w-full shrink-0 self-start overflow-hidden bg-subtle bg-cover bg-center ${
          coverRound ? "rounded-full" : "rounded-3xl"
        } ${layout.sideBySide ? "" : "mx-auto sm:self-center"}`}
        style={{
          aspectRatio: coverRatio,
          width: coverWidth,
          ...(coverUrl ? { backgroundImage: `url(${JSON.stringify(coverUrl)})` } : {}),
        }}
      />
    );

  const content = (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      {Object.entries(layout.regions).map(([id, grid]) => (
        <DetailGridView
          key={id}
          grid={grid}
          fieldsById={fieldsById}
          editing={editing}
          renderContext={renderContext}
          inline={editing ? undefined : inline}
        />
      ))}
    </div>
  );

  if (layout.sideBySide) {
    return (
      <div className={`flex flex-col gap-5 sm:flex-row ${layout.cover === "right" ? "sm:flex-row-reverse" : ""}`}>
        {cover}
        {content}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {cover}
      {content}
    </div>
  );
}

function DetailGridView({
  grid,
  fieldsById,
  editing,
  renderContext,
  inline,
}: {
  grid: ResolvedGrid<CardEligibleProperty>;
  fieldsById: Map<string, FieldData>;
  editing: boolean;
  renderContext: RenderContext;
  inline?: InlineEdit;
}) {
  return (
    <div
      className="grid gap-4"
      style={{
        gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))`,
        alignContent: grid.align ?? "start",
      }}
    >
      {grid.boxes.map((box) => {
        // A folded box takes no track; the neighbour it merged into spans over it.
        if (box.merged) return null;

        const boxFields = box.fields
          .map((resolved) => (resolved.property ? fieldsById.get(resolved.property.notionPropertyId) : undefined))
          .filter((field): field is FieldData => Boolean(field));

        return (
          <div
            key={box.id}
            className="min-w-0"
            style={{
              gridColumn: box.colSpan > 1 ? `span ${box.colSpan}` : undefined,
              gridRow: box.rowSpan > 1 ? `span ${box.rowSpan}` : undefined,
            }}
          >
            {boxFields.length === 0 ? (
              <div className="h-full min-h-20 rounded-2xl border border-dashed border-line" />
            ) : (
              <div className="overflow-hidden rounded-2xl bg-surface ring-1 ring-line">
                {boxFields.map((field, index) => {
                  const inlineEditable = inline && canEditInline(field);
                  return (
                    <div key={field.propertyId} className={index ? "border-t border-line" : ""}>
                      {editing ? (
                        <div className="p-4">
                          {field.prefilled && <PrefilledMark />}
                          <EditField field={field} renderContext={renderContext} />
                        </div>
                      ) : inline && inline.activeId === field.propertyId ? (
                        <div className="bg-subtle/40 p-4">{inline.render(field)}</div>
                      ) : (
                        <div
                          className="group/inline grid grid-cols-1 gap-1 px-4 py-3 sm:grid-cols-3 sm:gap-3"
                          onDoubleClick={inlineEditable ? inlineDoubleClick(() => inline.start(field)) : undefined}
                        >
                          <div className="flex min-w-0 items-start gap-1 text-[13px] text-muted">
                            <span className="min-w-0 break-words">{labelOf(field)}</span>
                            {inlineEditable && (
                              <InlineEditButton label={labelOf(field)} onClick={() => inline.start(field)} />
                            )}
                          </div>
                          <div className="min-w-0 text-sm break-words text-ink sm:col-span-2">
                            <PropertyValue value={field.value} displayConfig={field.displayConfig} context={renderContext} />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Over a field a button filled in: the value is its preset, not what Notion holds yet. */
export function PrefilledMark() {
  return (
    <span className="mb-1.5 inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand-ink">
      <Icon name="sparkle" className="size-3" />
      Điền sẵn — chưa lưu
    </span>
  );
}

/** `field:<type>:<property id>` — ids, so a rename in Notion mid-edit still saves. */
export const fieldNameOf = (field: FieldData) => `field:${field.type}:${field.propertyId}`;

export function EditField({ field, renderContext }: { field: FieldData; renderContext: RenderContext }) {
  const fieldName = fieldNameOf(field);
  const label = labelOf(field);

  if (field.readonly || !field.editable) {
    return (
      <FieldRow
        label={label}
        hint={
          field.type === "button"
            ? undefined
            : field.type === "formula"
              ? "Tự tính theo công thức"
              : field.type === "key"
                ? "Tự đánh số khi tạo item"
                : field.readonly
              ? "Chỉ đọc — Notion không cho sửa kiểu này qua API"
              : "Chưa sửa được kiểu này trong Hallery"
        }
      >
        <div className="text-sm text-ink">
          <PropertyValue value={field.value} displayConfig={field.displayConfig} context={renderContext} />
        </div>
      </FieldRow>
    );
  }

  const defaultValue = getEditableValue(field.value);
  const manifest = <input type="hidden" name={FORM_FIELD_MANIFEST} value={fieldName} />;
  const inputId = `edit-${field.propertyId}`;

  if (field.type === "number" && field.displayConfig.kind === "duration") {
    return (
      <>
        {manifest}
        <DurationField fieldName={fieldName} label={label} totalMinutes={Number(defaultValue) || 0} />
      </>
    );
  }

  switch (field.type) {
    case "rich_text":
      return (
        <FieldRow label={label} htmlFor={inputId}>
          {manifest}
          <textarea id={inputId} name={fieldName} defaultValue={String(defaultValue)} rows={3} className="input" />
          <RichTextWarning value={field.value} />
        </FieldRow>
      );
    case "checkbox":
      return (
        <label className="flex items-center gap-2 text-sm text-ink">
          {manifest}
          <input type="checkbox" name={fieldName} defaultChecked={Boolean(defaultValue)} className="size-4 accent-brand" />
          {label}
        </label>
      );
    case "number":
      return (
        <FieldRow label={label} htmlFor={inputId}>
          {manifest}
          {/* step="any": the default step of 1 made the browser refuse 3.5 as "invalid". */}
          <input
            id={inputId}
            type="number"
            step="any"
            inputMode="decimal"
            name={fieldName}
            defaultValue={String(defaultValue)}
            className="input"
          />
        </FieldRow>
      );
    case "date":
      return (
        <>
          {manifest}
          <DateField
            fieldName={fieldName}
            label={label}
            value={field.value.type === "date" ? field.value.date : null}
          />
        </>
      );
    case "select":
    case "status":
    case "multi_select":
      return (
        <>
          {manifest}
          <ChoiceField field={field} fieldName={fieldName} label={label} />
        </>
      );
    case "color": {
      const labelId = `label-${field.propertyId}`;
      const raw = (field.value as unknown as { color?: unknown }).color;
      return (
        <div className="flex flex-col">
          {manifest}
          <span id={labelId} className="field-label">
            {label}
          </span>
          <ColorPicker name={fieldName} label={label} labelledBy={labelId} initial={colorToText(parseColorValue(raw))} />
        </div>
      );
    }
    case "category": {
      const labelId = `label-${field.propertyId}`;
      const picked = parseCategoryEntries((field.value as unknown as { category?: unknown }).category).map((entry) => entry.id);
      return (
        <div className="flex flex-col">
          {manifest}
          <span id={labelId} className="field-label">
            {label}
          </span>
          <CategoryPicker
            name={fieldName}
            label={label}
            labelledBy={labelId}
            options={field.category?.options ?? []}
            multiple={field.category?.multiple ?? false}
            ready={field.category?.ready ?? false}
            initial={picked}
            galleryId={renderContext.galleryId}
            propertyId={field.propertyId}
          />
        </div>
      );
    }
    default:
      return (
        <FieldRow label={label} htmlFor={inputId}>
          {manifest}
          <input
            id={inputId}
            type={field.type === "url" ? "url" : field.type === "email" ? "email" : field.type === "phone_number" ? "tel" : "text"}
            name={fieldName}
            defaultValue={String(defaultValue)}
            className="input"
          />
        </FieldRow>
      );
  }
}

/** Editing text as plain text drops Notion formatting; say so before it happens. */
function RichTextWarning({ value }: { value: FieldData["value"] }) {
  const parts = value.type === "rich_text" ? value.rich_text : value.type === "title" ? value.title : [];
  const formatted = parts.some(
    (part) =>
      part.type !== "text" ||
      part.href ||
      part.annotations.bold ||
      part.annotations.italic ||
      part.annotations.code ||
      part.annotations.strikethrough ||
      part.annotations.underline ||
      part.annotations.color !== "default",
  );
  if (!formatted) return null;
  return (
    <span className="field-hint">
      Có định dạng (đậm, link, mention…). Chỉ khi bạn sửa nội dung, định dạng mới bị thay bằng chữ thường.
    </span>
  );
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Local calendar date and clock time of a Notion date string. */
function splitDate(iso: string | null | undefined): { date: string; time: string } {
  if (!iso) return { date: "", time: "" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return { date: iso, time: "" };
  const value = new Date(iso);
  if (!Number.isFinite(value.getTime())) return { date: iso.slice(0, 10), time: "" };
  return {
    date: `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`,
    time: `${pad(value.getHours())}:${pad(value.getMinutes())}`,
  };
}

/** A date plus an optional time, as Notion wants it: with this browser's UTC offset. */
function joinDate(date: string, time: string): string {
  if (!date) return "";
  if (!time) return date;
  const local = new Date(`${date}T${time}:00`);
  const offset = -local.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${date}T${time}:00${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

/**
 * A date with its time and end kept intact. The old editor showed only the start day, so
 * saving any field rewrote "10/09 08:00 → 12/09" as a bare "10/09".
 */
function DateField({
  fieldName,
  label,
  value,
}: {
  fieldName: string;
  label: string;
  value: { start: string; end: string | null } | null;
}) {
  const initialStart = splitDate(value?.start);
  const initialEnd = splitDate(value?.end);
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [withTime, setWithTime] = useState(Boolean(initialStart.time));
  const [withEnd, setWithEnd] = useState(Boolean(value?.end));

  return (
    <FieldRow label={label}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label={`${label} — ngày`}
            value={start.date}
            onChange={(event) => setStart({ ...start, date: event.target.value })}
            className="input w-auto"
          />
          {withTime && (
            <input
              type="time"
              aria-label={`${label} — giờ`}
              value={start.time}
              onChange={(event) => setStart({ ...start, time: event.target.value })}
              className="input w-auto"
            />
          )}
          {withEnd && (
            <>
              <span className="text-sm text-muted">→</span>
              <input
                type="date"
                aria-label={`${label} — ngày kết thúc`}
                value={end.date}
                onChange={(event) => setEnd({ ...end, date: event.target.value })}
                className="input w-auto"
              />
              {withTime && (
                <input
                  type="time"
                  aria-label={`${label} — giờ kết thúc`}
                  value={end.time}
                  onChange={(event) => setEnd({ ...end, time: event.target.value })}
                  className="input w-auto"
                />
              )}
            </>
          )}
        </div>
        {/* A time and an end only mean something once there is a day; until then the field
            is one box. A date that already has either keeps its switches. */}
        {(start.date || withTime || withEnd) && (
          <div className="flex animate-swap-in flex-wrap gap-3 text-xs text-muted">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={withTime} onChange={(event) => setWithTime(event.target.checked)} className="accent-brand" />
              Có giờ
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={withEnd} onChange={(event) => setWithEnd(event.target.checked)} className="accent-brand" />
              Có ngày kết thúc
            </label>
            {start.date && (
              <button
                type="button"
                onClick={() => {
                  setStart({ date: "", time: "" });
                  setEnd({ date: "", time: "" });
                }}
                className="link text-xs"
              >
                Xoá ngày
              </button>
            )}
          </div>
        )}
      </div>
      <input type="hidden" name={fieldName} value={joinDate(start.date, withTime ? start.time : "")} />
      <input
        type="hidden"
        name={`${fieldName}${DATE_END_SUFFIX}`}
        value={withEnd && start.date ? joinDate(end.date, withTime ? end.time : "") : ""}
      />
    </FieldRow>
  );
}

function DurationField({
  fieldName,
  label,
  totalMinutes,
}: {
  fieldName: string;
  label: string;
  totalMinutes: number;
}) {
  const [hours, setHours] = useState(Math.floor(totalMinutes / 60));
  const [minutes, setMinutes] = useState(totalMinutes % 60);

  return (
    <FieldRow label={label} hint={`Lưu xuống Notion dưới dạng tổng phút (${formatDuration(hours * 60 + minutes)})`}>
      <div className="flex items-center gap-2">
        <input
          type="number"
          min={0}
          aria-label={`${label} — giờ`}
          value={hours}
          onChange={(e) => setHours(Number(e.target.value) || 0)}
          className="input w-20"
        />
        <span className="text-sm text-muted">giờ</span>
        <input
          type="number"
          min={0}
          max={59}
          aria-label={`${label} — phút`}
          value={minutes}
          onChange={(e) => setMinutes(Number(e.target.value) || 0)}
          className="input w-20"
        />
        <span className="text-sm text-muted">phút</span>
      </div>
      <input type="hidden" name={fieldName} value={hours * 60 + minutes} />
    </FieldRow>
  );
}

/** A select, status or multi-select as pills; typing a new name creates it (status: choose only). */
function ChoiceField({ field, fieldName, label }: { field: FieldData; fieldName: string; label: string }) {
  const value = field.value;
  const initial =
    value.type === "multi_select"
      ? value.multi_select.map((option) => option.name)
      : value.type === "select"
        ? [value.select?.name ?? ""]
        : value.type === "status"
          ? [value.status?.name ?? ""]
          : [];
  const labelId = `label-${field.propertyId}`;
  return (
    <div className="flex flex-col">
      <span id={labelId} className="field-label">
        {label}
      </span>
      <OptionPicker
        name={fieldName}
        label={label}
        labelledBy={labelId}
        options={field.options ?? []}
        colors={field.optionColors}
        multiple={field.type === "multi_select"}
        initial={initial}
        allowCreate={field.type !== "status"}
      />
    </div>
  );
}

function FieldRow({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="field-label">
          {label}
        </label>
      ) : (
        <span className="field-label">{label}</span>
      )}
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}
