"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  ARRANGEMENTS,
  MAX_COLS,
  MAX_OVERLAY_FIELDS,
  MAX_ROWS,
  TITLE_FIELD_ID,
  CARD_WIDTH_FACTOR,
  arrangementsFor,
  canExtend,
  cardKindOf,
  isRoundCover,
  makeGrid,
  maxRowsBesideCover,
  mergeBoxes,
  resizeGrid,
  spanOf,
  swapGridTrack,
  unmergeBoxes,
  type ArrangementId,
  type CardField,
  type CardKind,
  type CardLayout,
  type CoverOrientation,
  type FrameAlign,
  type Grid,
  type GridBox,
} from "@/lib/card-layout";
import {
  CONTENT_IMAGE,
  COVER_RATIOS,
  MAX_DETAIL_WIDTH,
  MIN_DETAIL_WIDTH,
  PAGE_COVER,
  PROPERTY_PREFIX,
} from "@/lib/notion-cover";
import { parseDisplayConfig, type DisplayConfig } from "@/lib/display-config";
import { parseNativeButton, type NativeButtonConfig } from "@/lib/native-button";
import { halleryButtonValue, type PagePropertyValue } from "@/lib/page-properties";
import type { RelationLink, RenderContext } from "@/lib/property-render";
import { PropertyValue } from "@/components/property-value";
import { CardIcon } from "@/components/gallery-card";
import { applyDrop, findLayoutField, placeField, setFieldLabel } from "@/lib/card-layout-edit";
import { PROPERTY_SEARCH_PLACEHOLDER, matchesPropertySearch, splitButtons } from "@/lib/property-search";
import { ButtonEditorDialog, NewButtonButton } from "@/components/button-editor";
import { FORM_FIELD_TYPES, type FormDefaults } from "@/lib/create-form";
import { FormFieldPanel } from "./form-field-panel";
import { saveCardLayout, type SaveCardLayoutState } from "./actions";
import { ArrangementGlyph, RatioGlyph } from "./glyphs";
import { PropertyPanel, type PanelProperty } from "./property-panel";
import { LayoutPanel } from "./layout-panel";
import { Icon } from "@/components/icons";
import { claimPopupTurn, usePopupTurn } from "@/lib/use-popup-turn";

export type EditableCardProperty = PanelProperty & { detailDisplayConfig: string };
export type CoverShape = { aspect: CoverOrientation; ratio: string };
export type PreviewRecord = {
  pageId: string;
  title: string;
  icon: string | null;
  /** Raw Notion values by property id, so the preview renders them exactly as a card does. */
  values: Record<string, PagePropertyValue>;
  coverUrls: Record<string, string | null>;
};

/**
 * The width a card of this kind gets on the Gallery, for a Gallery as wide as `contentWidth`.
 * Mirrors `.gallery-grid` in globals.css: the same column caps at the same container widths,
 * and the same gaps. The settings page sits in the same frame with the same padding as the
 * Gallery, so its width stands in for the Gallery's.
 */
function galleryCardWidth(contentWidth: number, cardsPerRow: number, kind: CardKind): number {
  const cap = contentWidth <= 619 ? 2 : contentWidth <= 859 ? 3 : contentWidth <= 1099 ? 4 : Infinity;
  const cols = Math.min(cardsPerRow, cap);
  const gap = contentWidth <= 619 ? 14 : 20;
  const base = (contentWidth - (cols - 1) * gap) / cols;
  return Math.min(contentWidth, base * CARD_WIDTH_FACTOR[kind]);
}

/**
 * The content-box width of an element, kept current as it resizes. Null until measured.
 * `adjust` corrects the measurement at the moment it is taken.
 */
function useContentWidth<T extends HTMLElement>(adjust?: (width: number) => number) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState<number | null>(null);
  const adjustRef = useRef(adjust);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      const measured = entry.contentRect.width;
      setWidth(adjustRef.current ? adjustRef.current(measured) : measured);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * This screen's width as the Gallery would have it. A Gallery is long enough to scroll and
 * this screen usually is not, so the Gallery loses a page scrollbar's width that this one
 * still has.
 */
function asGalleryWidth(width: number): number {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:-999px;width:100px;height:100px;overflow-y:scroll";
  document.body.append(probe);
  const scrollbar = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  const current = window.innerWidth - document.documentElement.clientWidth;
  return width - Math.max(0, scrollbar - current);
}

/** The three things this screen arranges. They share a format and an editor, nothing else. */
export type ViewMode = "gallery" | "detail" | "form";

/** Roughly the popup the form opens in, so the preview is honest about its width. */
const FORM_PREVIEW_WIDTH = 420;

const ORIENTATIONS: { value: CoverOrientation; label: string }[] = [
  { value: "landscape", label: "Ngang" },
  { value: "portrait", label: "Dọc" },
  { value: "square", label: "Đối xứng" },
];

/**
 * The symmetric family. Both are the same 1:1 frame, so they belong under one orientation
 * rather than competing with Ngang and Dọc — the choice between them is how it is drawn.
 */
const SYMMETRIC_SHAPES: { value: CoverOrientation; label: string }[] = [
  { value: "square", label: "Vuông" },
  { value: "circle", label: "Tròn" },
];

/** True for either member of that family, so the one button covers both. */
function isSymmetric(aspect: CoverOrientation): boolean {
  return aspect === "square" || aspect === "circle";
}

export function CardLayoutEditor({
  galleryId,
  viewId,
  properties,
  initialShape,
  initialDetailShape,
  initialFormShape,
  initialLayout,
  initialDetailLayout,
  initialFormLayout,
  initialFormDefaults,
  initialDetailWidth,
  initialCoverSource,
  initialFormCoverTarget,
  imageProperties,
  uploadProperties,
  previewItems,
  previewRelations,
  cardsPerRow,
  initialMode,
  tableView,
}: {
  galleryId: string;
  viewId: string;
  /** Which of the three arrangements opens first — links from the form or detail land on theirs. */
  initialMode?: ViewMode;
  /** A table view draws no cards, so only the Card Detail and the form are arranged here. */
  tableView?: boolean;
  properties: EditableCardProperty[];
  initialShape: CoverShape;
  initialDetailShape: CoverShape;
  initialFormShape: CoverShape;
  initialLayout: CardLayout;
  initialDetailLayout: CardLayout;
  initialFormLayout: CardLayout;
  initialFormDefaults: FormDefaults;
  initialDetailWidth: number;
  initialCoverSource: string;
  initialFormCoverTarget: string;
  imageProperties: string[];
  uploadProperties: string[];
  previewItems: PreviewRecord[];
  /** Titles and links for the relations on the sampled items. */
  previewRelations: Record<string, RelationLink>;
  /** The view's cards per row, which decides how wide a card really is. */
  cardsPerRow: number;
}) {
  const [mode, setMode] = useState<ViewMode>(
    tableView && (initialMode ?? "gallery") === "gallery" ? "detail" : (initialMode ?? "gallery"),
  );

  // All three arrangements live here at once so switching views costs nothing and one save
  // commits the set — a half-saved screen is worse than a slightly larger form.
  const [galleryLayout, setGalleryLayout] = useState<CardLayout>(initialLayout);
  const [detailLayout, setDetailLayout] = useState<CardLayout>(initialDetailLayout);
  const [formLayout, setFormLayout] = useState<CardLayout>(initialFormLayout);
  const [galleryConfigs, setGalleryConfigs] = useState<Record<string, DisplayConfig>>({});
  const [detailConfigs, setDetailConfigs] = useState<Record<string, DisplayConfig>>({});
  const [formDefaults, setFormDefaults] = useState<FormDefaults>(initialFormDefaults);
  const [detailWidth, setDetailWidth] = useState(initialDetailWidth);
  // This source controls gallery cards, so it belongs to the selected view.
  const [coverSource, setCoverSource] = useState(initialCoverSource);
  const [formCoverTarget, setFormCoverTarget] = useState(initialFormCoverTarget);

  const detailMode = mode === "detail";
  const formMode = mode === "form";
  const layout = formMode ? formLayout : detailMode ? detailLayout : galleryLayout;
  const setLayout = formMode ? setFormLayout : detailMode ? setDetailLayout : setGalleryLayout;
  const configs = detailMode ? detailConfigs : galleryConfigs;
  const setConfigs = detailMode ? setDetailConfigs : setGalleryConfigs;

  // A form has nothing to format — it draws inputs — and can only offer the property types
  // Hallery is able to write back. Its cover is a picker rather than a picture.
  const formEligible = useMemo(
    () => new Set(properties.filter((p) => FORM_FIELD_TYPES.has(p.notionPropertyType)).map((p) => p.notionPropertyId)),
    [properties],
  );

  const [galleryShape, setGalleryShape] = useState<CoverShape>(initialShape);
  const [detailShape, setDetailShape] = useState<CoverShape>(initialDetailShape);
  const [formShape, setFormShape] = useState<CoverShape>(initialFormShape);
  const shape = formMode ? formShape : detailMode ? detailShape : galleryShape;
  const setShape = formMode ? setFormShape : detailMode ? setDetailShape : setGalleryShape;

  const [selected, setSelected] = useState<string | null>(null);
  /** The button whose settings popup is open, by property id. */
  const [buttonDialog, setButtonDialog] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [recordPreview, setRecordPreview] = useState(true);
  const [editingLayout, setEditingLayout] = useState(true);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [contentImage, setContentImage] = useState<{ pageId: string; url: string | null } | null>(null);
  const previewItem = previewItems[previewIndex] ?? null;

  useEffect(() => {
    if (coverSource !== CONTENT_IMAGE || !previewItem) {
      return;
    }

    let active = true;
    void fetch(`/api/galleries/${galleryId}/content-image?pageId=${encodeURIComponent(previewItem.pageId)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { url?: unknown } | null) => {
        if (active) setContentImage({ pageId: previewItem.pageId, url: typeof data?.url === "string" ? data.url : null });
      })
      .catch(() => {
        if (active) setContentImage({ pageId: previewItem.pageId, url: null });
      });
    return () => {
      active = false;
    };
  }, [coverSource, galleryId, previewItem]);

  const pickRandomPreview = () => {
    if (previewItems.length < 2) return;
    setPreviewIndex((current) => {
      let next = current;
      while (next === current) next = Math.floor(Math.random() * previewItems.length);
      return next;
    });
  };

  /** Makes the detail match the card, which is the state it starts in before anyone edits it. */
  function syncFromGalleryCard() {
    setDetailLayout(galleryLayout);
    setDetailShape(galleryShape);
    setDetailWidth(initialDetailWidth);
    setDetailConfigs(
      Object.fromEntries(
        properties.map((p) => [
          p.notionPropertyId,
          { ...parseDisplayConfig(p.displayConfig), ...(galleryConfigs[p.notionPropertyId] ?? {}) },
        ]),
      ),
    );
    setSelected(null);
    setEditingLayout(true);
  }

  const action = saveCardLayout.bind(null, galleryId, viewId);
  const [state, formAction, pending] = useActionState<SaveCardLayoutState, FormData>(action, { error: null });

  // Everything the form would submit, as one string: unsaved work is any difference from
  // the last save. Cheap — the layouts are a few kilobytes at most.
  const signature = JSON.stringify([
    galleryLayout,
    detailLayout,
    formLayout,
    galleryShape,
    detailShape,
    formShape,
    detailWidth,
    coverSource,
    formCoverTarget,
    galleryConfigs,
    detailConfigs,
    formDefaults,
  ]);
  const [savedSignature, setSavedSignature] = useState(signature);
  const [justSaved, setJustSaved] = useState(false);
  const [wasPending, setWasPending] = useState(false);
  const [submitted, setSubmitted] = useState(signature);
  if (wasPending !== pending) {
    setWasPending(pending);
    // A save that just finished without an error makes what was submitted the new baseline.
    if (!pending && !state.error) {
      setSavedSignature(submitted);
      setJustSaved(true);
    }
  }
  const dirty = signature !== savedSignature;
  if (justSaved && dirty) setJustSaved(false);

  // Leaving with unsaved changes asks first — tabs, the back link and closing the window.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    const onClick = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!anchor || anchor.getAttribute("target") === "_blank") return;
      if (!window.confirm("Bố cục có thay đổi chưa lưu. Rời trang và bỏ các thay đổi đó?")) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  );

  const spec = ARRANGEMENTS[layout.arrangement];
  const regions: string[] = [...spec.regions];
  const coverRatio = shape.ratio.replace(":", " / ");
  const cardKind = cardKindOf(layout.arrangement, shape.aspect, layout.extended);
  const byId = useMemo(() => new Map(properties.map((p) => [p.notionPropertyId, p])), [properties]);

  // What each property is drawn with in the open view: this session's edits, else what is
  // stored — a detail with nothing of its own falls back to the card's, as it does live.
  const effectiveConfigs = useMemo(() => {
    const result: Record<string, DisplayConfig> = {};
    for (const p of properties) {
      const stored = detailMode ? p.detailDisplayConfig || p.displayConfig : p.displayConfig;
      result[p.notionPropertyId] = configs[p.notionPropertyId] ?? parseDisplayConfig(stored);
    }
    return result;
  }, [properties, configs, detailMode]);

  // Native buttons as the Gallery resolves them (own label → renamed → Notion name).
  const buttons = useMemo(() => {
    const result: Record<string, NativeButtonConfig> = {};
    for (const p of properties) {
      if (p.notionPropertyType !== "button") continue;
      const config = parseNativeButton(parseDisplayConfig(p.displayConfig).button);
      if (!config) continue;
      result[p.notionPropertyId] = {
        ...config,
        label: config.label || effectiveConfigs[p.notionPropertyId]?.nameOverride?.trim() || p.notionPropertyName,
      };
    }
    return result;
  }, [properties, effectiveConfigs]);

  const [formRef, contentWidth] = useContentWidth<HTMLFormElement>(asGalleryWidth);
  // A detail is sized in pixels and the form is a popup; only the card follows the grid.
  const previewWidth = detailMode
    ? detailWidth
    : formMode
      ? FORM_PREVIEW_WIDTH
      : contentWidth
        ? galleryCardWidth(contentWidth, cardsPerRow, cardKind)
        : 340 * CARD_WIDTH_FACTOR[cardKind];

  const placed = useMemo(() => {
    const ids = new Set<string>(layout.overlay.map((f) => f.id));
    const walk = (grid: Grid) => {
      for (const box of grid.boxes) box.fields.forEach((f) => ids.add(f.id));
    };
    Object.values(layout.regions).forEach(walk);
    return ids;
  }, [layout]);

  const unplaced = [
    ...(placed.has(TITLE_FIELD_ID) ? [] : [{ id: TITLE_FIELD_ID, name: "Tiêu đề", type: "title" }]),
    ...properties
      // A form can only offer what Hallery can write, so the rest never reaches the tray.
      .filter((p) => !placed.has(p.notionPropertyId) && (!formMode || formEligible.has(p.notionPropertyId)))
      .map((p) => ({ id: p.notionPropertyId, name: p.notionPropertyName, type: p.notionPropertyType })),
  ].filter((entry) => matchesPropertySearch(entry, search));

  /* ── mutations ─────────────────────────────────────────────────────────── */

  /** Drops a field into a box, or into the overlay, undoing a merge if it landed on one. */
  const place = (id: string, target: string, beforeId?: string) =>
    setLayout((current) => placeField(current, id, target, beforeId));

  function handleDragEnd({ active, over }: DragEndEvent) {
    setDragging(null);
    if (!over) return;
    const id = String(active.id).replace("field:", "");
    setLayout((current) => applyDrop(current, id, String(over.id)));
  }

  const setShowLabel = (id: string, showLabel: boolean) =>
    setLayout((current) => setFieldLabel(current, id, showLabel));

  /**
   * A landscape cover cannot sit beside its text, so switching shape has to pull the
   * arrangement back to one that shape actually offers.
   */
  const changeShape = (next: CoverShape) => {
    setShape(next);
    const allowed = arrangementsFor(next.aspect);
    if (!allowed.includes(layout.arrangement)) setArrangement(allowed[0]);
  };

  const setArrangement = (arrangement: ArrangementId) =>
    setLayout((current) => {
      const nextRegions = ARRANGEMENTS[arrangement].regions;
      const carried = Object.values(current.regions);
      const regions: Record<string, Grid> = {};
      nextRegions.forEach((id, index) => {
        regions[id] = carried[index] ?? makeGrid(1, 1);
      });
      // Frames that disappear hand their fields to the last surviving one.
      if (carried.length > nextRegions.length && nextRegions.length > 0) {
        const last = nextRegions[nextRegions.length - 1];
        const extra = carried.slice(nextRegions.length).flatMap((grid) => grid.boxes.flatMap((b) => b.fields));
        const boxes = [...regions[last].boxes];
        boxes[boxes.length - 1] = {
          ...boxes[boxes.length - 1],
          fields: [...boxes[boxes.length - 1].fields, ...extra],
        };
        regions[last] = { ...regions[last], boxes };
      }
      return { ...current, arrangement, regions };
    });

  const alignRegion = (regionId: string, align: FrameAlign) =>
    setLayout((current) => ({
      ...current,
      regions: { ...current.regions, [regionId]: { ...current.regions[regionId], align } },
    }));

  const resizeRegion = (regionId: string, cols: 1 | 2, rows: number) =>
    setLayout((current) => ({
      ...current,
      regions: { ...current.regions, [regionId]: resizeGrid(current.regions[regionId], cols, rows) },
    }));

  const mergeSelection = (regionId: string, boxIds: string[]) =>
    setLayout((current) => ({ ...current, regions: { ...current.regions, [regionId]: mergeBoxes(current.regions[regionId], boxIds) } }));
  const unmergeSelection = (regionId: string, boxIds: string[]) =>
    setLayout((current) => ({ ...current, regions: { ...current.regions, [regionId]: unmergeBoxes(current.regions[regionId], boxIds) } }));
  const swapTrack = (regionId: string, axis: "row" | "column", from: number, to: number) =>
    setLayout((current) => ({ ...current, regions: { ...current.regions, [regionId]: swapGridTrack(current.regions[regionId], axis, from, to) } }));

  const rowCap = spec.sideBySide ? maxRowsBesideCover(shape.aspect, layout.ratio, shape.ratio) : MAX_ROWS;
  const rawSelected = selected && selected !== TITLE_FIELD_ID ? (byId.get(selected) ?? null) : null;
  // The panel edits whichever view is open. A detail with no settings of its own opens on
  // the card's, which is what it is currently rendering anyway.
  const selectedProperty =
    rawSelected && detailMode
      ? { ...rawSelected, displayConfig: rawSelected.detailDisplayConfig || rawSelected.displayConfig }
      : rawSelected;
  const selectedConfig = rawSelected ? (effectiveConfigs[rawSelected.notionPropertyId] ?? {}) : {};
  const selectedField = selected ? findLayoutField(layout, selected) : null;
  const buttonProperty = buttonDialog ? (byId.get(buttonDialog) ?? null) : null;
  const selectProperty = (id: string) => {
    setSelected(id);
    setEditingLayout(false);
  };
  const draggingLabel =
    dragging === TITLE_FIELD_ID ? "Tiêu đề" : dragging ? byId.get(dragging)?.notionPropertyName : null;

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={() => setSubmitted(signature)}
      className="flex flex-col gap-4 pb-20 lg:h-[calc(100dvh-12rem)] lg:min-h-[32rem] lg:flex-row lg:pb-2"
    >
      <input type="hidden" name="layout" value={JSON.stringify(galleryLayout)} />
      <input type="hidden" name="detailLayout" value={JSON.stringify(detailLayout)} />
      <input type="hidden" name="coverAspect" value={galleryShape.aspect} />
      <input type="hidden" name="coverRatio" value={galleryShape.ratio} />
      <input type="hidden" name="detailCoverAspect" value={detailShape.aspect} />
      <input type="hidden" name="detailCoverRatio" value={detailShape.ratio} />
      <input type="hidden" name="detailWidth" value={detailWidth} />
      <input type="hidden" name="coverSource" value={coverSource} />
      <input type="hidden" name="formCoverTarget" value={formCoverTarget} />
      <input type="hidden" name="formCoverAspect" value={formShape.aspect} />
      <input type="hidden" name="formCoverRatio" value={formShape.ratio} />
      <input type="hidden" name="propertyConfigs" value={JSON.stringify(galleryConfigs)} />
      <input type="hidden" name="detailPropertyConfigs" value={JSON.stringify(detailConfigs)} />
      <input type="hidden" name="formLayout" value={JSON.stringify(formLayout)} />
      <input type="hidden" name="formDefaults" value={JSON.stringify(formDefaults)} />

      <DndContext
        id="card-layout"
        sensors={sensors}
        onDragStart={({ active }: DragStartEvent) => setDragging(String(active.id).replace("field:", ""))}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setDragging(null)}
      >
        {/* 1 + 2 + 3 */}
        <div className="flex w-full shrink-0 flex-col gap-3 lg:w-80">
          <ModeSwitch
            mode={mode}
            withoutCard={tableView}
              onChange={(next) => {
                setMode(next);
                setSelected(null);
                setEditingLayout(true);
            }}
          />

          {detailMode && (
            <DetailBar
              width={detailWidth}
              onWidth={setDetailWidth}
              onSync={syncFromGalleryCard}
            />
          )}

          {formMode ? (
            <CoverTargetSelect
              value={formCoverTarget}
              uploadProperties={uploadProperties}
              onChange={setFormCoverTarget}
            />
          ) : (
            <CoverSourceSelect
              value={coverSource}
              imageProperties={imageProperties}
              onChange={setCoverSource}
            />
          )}

          <div className="flex items-stretch gap-2">
            <CoverShapeButton shape={shape} onChange={changeShape} />
            <ArrangementButton
              value={layout.arrangement}
              orientation={shape.aspect}
              extended={layout.extended}
              onChange={(arrangement, extended) => {
                setArrangement(arrangement);
                setLayout((c) => ({ ...c, extended }));
              }}
            />
            <button
              type="button"
              aria-label="Chỉnh khung bố cục"
              title="Chỉnh khung bố cục"
              aria-pressed={editingLayout}
              onClick={() => {
                setEditingLayout(true);
                setSelected(null);
              }}
              className={`flex w-10 shrink-0 items-center justify-center rounded-xl text-sm ring-1 transition-colors ${
                editingLayout
                  ? "bg-brand text-on-brand ring-brand"
                  : "bg-surface text-muted ring-line-strong hover:text-ink"
              }`}
            >
              <Icon name="grid" />
            </button>
          </div>
          <PropertyList
            entries={unplaced}
            search={search}
            onSearch={setSearch}
            selected={selected}
            onSelect={selectProperty}
            // A form only takes what Hallery can write, so it has no button group at all.
            buttonGroup={formMode ? undefined : <NewButtonButton galleryId={galleryId} onCreated={setButtonDialog} />}
          />
        </div>

        {/* 4 */}
        <div className="flex min-h-[28rem] min-w-0 flex-1 flex-col gap-3">
          <div className="flex flex-1 flex-col overflow-hidden rounded-3xl bg-subtle ring-1 ring-line">
            <div className="flex flex-1 justify-center overflow-auto p-6 pb-24">
              <CardCanvas
                layout={layout}
                coverRatio={coverRatio}
                coverUrl={
                  recordPreview
                    ? coverSource === CONTENT_IMAGE
                      ? (contentImage?.pageId === previewItem?.pageId ? contentImage.url : null)
                      : (previewItem?.coverUrls[coverSource] ?? null)
                    : null
                }
                title={recordPreview ? (previewItem?.title ?? "Item mẫu") : "Item mẫu"}
                icon={recordPreview ? (previewItem?.icon ?? null) : null}
                byId={byId}
                values={recordPreview ? (previewItem?.values ?? {}) : {}}
                configs={effectiveConfigs}
                context={{
                  galleryId,
                  pageId: (recordPreview && previewItem?.pageId) || "",
                  surface: detailMode ? "detail" : "card",
                  relations: previewRelations,
                  buttons,
                }}
                selected={selected}
                onSelect={selectProperty}
                onRemove={(id) => {
                  place(id, "tray");
                  setSelected(null);
                  setEditingLayout(true);
                }}
                cardKind={cardKind}
                widthOverride={previewWidth}
                widthNote={
                  mode === "gallery"
                    ? `Rộng ${Math.round(previewWidth)}px — bằng card thật trên Gallery ở cỡ cửa sổ này`
                    : undefined
                }
                // The form previews as inputs, since that is what it will actually be.
                asInputs={formMode}
                shapeIsRound={isRoundCover(shape.aspect)}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line bg-surface px-4 py-2 text-xs text-ink-soft">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={recordPreview}
                  onChange={(event) => setRecordPreview(event.target.checked)}
                />
                Xem bằng dữ liệu thật
              </label>
              <button
                type="button"
                onClick={pickRandomPreview}
                disabled={!recordPreview || previewItems.length < 2}
                className="rounded border border-line-strong px-2 py-1 text-[11px] font-medium text-ink-soft hover:border-stone-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Random
              </button>
            </div>
          </div>

          {state.error && <p className="text-sm text-red-600">{state.error}</p>}
        </div>

        {/* 5 */}
        <div className="w-full shrink-0 lg:w-80">
          {formMode && !editingLayout ? (
            <FormFieldPanel
              key={`form:${selected ?? "none"}`}
              propertyName={selected === TITLE_FIELD_ID ? "Tiêu đề" : (rawSelected?.notionPropertyName ?? null)}
              propertyType={selected === TITLE_FIELD_ID ? "title" : (rawSelected?.notionPropertyType ?? null)}
              config={formDefaults[selected ?? ""] ?? {}}
              onChange={(next) => selected && setFormDefaults((c) => ({ ...c, [selected]: next }))}
            />
          ) : editingLayout ? (
            <LayoutPanel
              regions={regions.map((id) => ({ id, grid: layout.regions[id] }))}
              regionLabel={(id) =>
                regions.length > 1 ? (id === "main" ? "Khung cạnh ảnh" : "Khung dưới") : "Khung nội dung"
              }
              rowCap={(id) => (id === "main" && spec.sideBySide ? rowCap : MAX_ROWS)}
              ratio={layout.ratio}
              showRatio={spec.sideBySide}
              onResize={resizeRegion}
              onAlign={alignRegion}
              onRatio={(ratio) => setLayout((c) => ({ ...c, ratio }))}
              onMergeSelection={mergeSelection}
              onUnmergeSelection={unmergeSelection}
              onSwapTrack={swapTrack}
            />
          ) : (
            <PropertyPanel
              key={`${mode}:${selected ?? "none"}`}
              property={selectedProperty}
              config={selectedConfig}
              isTitle={selected === TITLE_FIELD_ID}
              showLabel={selectedField?.showLabel ?? true}
              onToggleLabel={() => selected && setShowLabel(selected, !(selectedField?.showLabel ?? true))}
              onChange={(propertyId, config) => setConfigs((c) => ({ ...c, [propertyId]: config }))}
              onConfigureButton={
                selectedProperty?.notionPropertyType === "button"
                  ? () => setButtonDialog(selectedProperty.notionPropertyId)
                  : undefined
              }
            />
          )}
        </div>

        {buttonDialog && (
          <ButtonEditorDialog
            key={buttonDialog}
            galleryId={galleryId}
            propertyId={buttonDialog}
            propertyName={buttonProperty?.notionPropertyName ?? "Nút mới"}
            initial={buttonProperty ? parseNativeButton(parseDisplayConfig(buttonProperty.displayConfig).button) : null}
            onClose={() => setButtonDialog(null)}
          />
        )}

        <div className="fixed right-6 bottom-6 z-40 flex items-center gap-3 rounded-full bg-surface/90 py-1.5 pr-1.5 pl-4 shadow-pop ring-1 ring-line backdrop-blur">
          <span className={`flex items-center gap-1.5 text-xs ${dirty ? "text-warn" : "text-muted"}`}>
            <span aria-hidden className={`size-1.5 rounded-full ${dirty ? "bg-warn" : "bg-brand"}`} />
            {pending ? "Đang lưu…" : dirty ? "Có thay đổi chưa lưu" : justSaved ? "Đã lưu" : "Không có thay đổi"}
          </span>
          <button type="submit" disabled={pending || !dirty} className="btn btn-primary">
            <Icon name="check" />
            Lưu bố cục
          </button>
        </div>

        <DragOverlay>
          {draggingLabel && (
            <span className="rounded-md border border-brand bg-surface px-2.5 py-1 text-sm shadow-lg">
              {draggingLabel}
            </span>
          )}
        </DragOverlay>
      </DndContext>
    </form>
  );
}

/* ── helpers ─────────────────────────────────────────────────────────────── */

/* ── 0: which view is being arranged ─────────────────────────────────────── */

function ModeSwitch({
  mode,
  withoutCard,
  onChange,
}: {
  mode: ViewMode;
  withoutCard?: boolean;
  onChange: (mode: ViewMode) => void;
}) {
  const tabs: { value: ViewMode; label: string }[] = [
    ...(withoutCard ? [] : [{ value: "gallery" as const, label: "Gallery card" }]),
    { value: "detail", label: "Card Detail" },
    { value: "form", label: "Form thêm" },
  ];

  return (
    <div role="tablist" aria-label="Chỉnh bố cục cho" className="segmented w-full">
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={mode === tab.value}
          onClick={() => onChange(tab.value)}
          className="flex-1 justify-center"
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/** Width and the sync shortcut — the two settings a detail has that a card does not. */
function DetailBar({
  width,
  onWidth,
  onSync,
}: {
  width: number;
  onWidth: (width: number) => void;
  onSync: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-2">
      <label className="flex items-center gap-2 text-xs text-ink-soft">
        <span className="shrink-0">Rộng</span>
        <input
          type="range"
          min={MIN_DETAIL_WIDTH}
          max={MAX_DETAIL_WIDTH}
          step={20}
          value={width}
          onChange={(event) => onWidth(Number(event.target.value))}
          className="min-w-0 flex-1 accent-emerald-600"
        />
        <span className="w-12 shrink-0 text-right font-mono text-[11px] text-muted">{width}px</span>
      </label>
      <button
        type="button"
        onClick={onSync}
        className="rounded-md border border-line-strong px-2 py-1.5 text-xs font-medium text-ink-soft hover:border-brand hover:text-brand-ink"
      >
        Sync từ gallery card
      </button>
    </div>
  );
}

/**
 * Which image a cover shows. Shared by both views on purpose: the source says where the
 * picture comes from, and a card and its detail showing different pictures of the same
 * item would just look like a bug.
 */
function CoverSourceSelect({
  value,
  imageProperties,
  onChange,
}: {
  value: string;
  imageProperties: string[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 rounded-xl border border-line bg-surface px-2.5 py-2 text-xs text-ink-soft">
      <span className="shrink-0">Ảnh</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 rounded border border-line-strong px-1 py-1 text-xs outline-none focus:border-brand"
      >
        <option value={PAGE_COVER}>Ảnh bìa của page</option>
        {imageProperties.map((name) => (
          <option key={name} value={`${PROPERTY_PREFIX}${name}`}>
            Prop: {name}
          </option>
        ))}
        <option value={CONTENT_IMAGE}>Ảnh trong nội dung page</option>
      </select>
    </label>
  );
}

/**
 * Where an image picked in the create form ends up.
 *
 * The mirror of the source select: the gallery asks where a picture comes from, the form
 * asks where one should be put. Of the properties, only Files is offered — a URL property
 * can point at a picture but cannot hold one — alongside the page's cover and its body.
 */
function CoverTargetSelect({
  value,
  uploadProperties,
  onChange,
}: {
  value: string;
  uploadProperties: string[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 rounded-xl border border-line bg-surface px-2.5 py-2 text-xs text-ink-soft">
      <span className="shrink-0">Lưu ảnh vào</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 rounded border border-line-strong px-1 py-1 text-xs outline-none focus:border-brand"
      >
        <option value={PAGE_COVER}>Ảnh bìa của page</option>
        <option value={CONTENT_IMAGE}>Nội dung page</option>
        {uploadProperties.map((name) => (
          <option key={name} value={`${PROPERTY_PREFIX}${name}`}>
            Prop: {name}
          </option>
        ))}
      </select>
    </label>
  );
}

/* ── 1: cover shape ──────────────────────────────────────────────────────── */

function CoverShapeButton({ shape, onChange }: { shape: CoverShape; onChange: (value: CoverShape) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(shape);
  const [nudge, setNudge] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  // A choice not yet confirmed keeps the popup open and flashes OK, rather than being
  // silently kept or lost. Only OK or Huỷ settle it.
  const tryClose = () => {
    if (draft.aspect !== shape.aspect || draft.ratio !== shape.ratio) {
      setNudge((n) => n + 1);
      return false;
    }
    setOpen(false);
    return true;
  };
  usePopupTurn(ref, open, tryClose);

  return (
    <div ref={ref} className="relative flex-1">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (open) return void tryClose();
          if (!claimPopupTurn()) return;
          setDraft(shape);
          setNudge(0);
          setOpen(true);
        }}
        className={`flex h-24 w-full flex-col items-center justify-center gap-1 rounded-2xl border bg-surface p-1.5 ${
          open ? "border-brand" : "border-line-strong hover:border-stone-500"
        }`}
      >
        <RatioGlyph ratio={shape.ratio} selected round={shape.aspect === "circle"} />
        <span className="font-mono text-[11px] text-ink-soft">
          {shape.aspect === "circle" ? "Tròn" : shape.ratio}
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Chiều ảnh"
          className="absolute left-0 top-full z-30 mt-2 w-72 animate-pop-in rounded-2xl border border-line bg-surface p-3 shadow-pop"
        >
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Chiều ảnh</p>
          <div className="mb-3 flex gap-1">
            {ORIENTATIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={
                  option.value === "square" ? isSymmetric(draft.aspect) : draft.aspect === option.value
                }
                onClick={() =>
                  setDraft({
                    // Staying within the symmetric family keeps whichever shape is already
                    // chosen; arriving from elsewhere starts on the square.
                    aspect: option.value === "square" && isSymmetric(draft.aspect) ? draft.aspect : option.value,
                    ratio: COVER_RATIOS[option.value][0],
                  })
                }
                className={`flex-1 rounded border px-2 py-1 text-xs ${
                  (option.value === "square" ? isSymmetric(draft.aspect) : draft.aspect === option.value)
                    ? "border-brand bg-brand-soft font-medium text-brand-ink"
                    : "border-line-strong text-ink-soft hover:border-stone-500"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          {isSymmetric(draft.aspect) ? (
            <div className="grid grid-cols-2 gap-2">
              {SYMMETRIC_SHAPES.map((option) => {
                const selected = draft.aspect === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setDraft({ aspect: option.value, ratio: "1:1" })}
                    className={`flex flex-col items-center gap-1 rounded-md border p-2 ${
                      selected ? "border-brand bg-brand-soft" : "border-line-strong hover:border-stone-500"
                    }`}
                  >
                    <RatioGlyph ratio="1:1" selected={selected} round={option.value === "circle"} />
                    <span className="text-[11px] text-ink-soft">{option.label}</span>
                  </button>
                );
              })}
            </div>
          ) : (
          <div className="grid grid-cols-3 gap-2">
            {COVER_RATIOS[draft.aspect].map((ratio) => {
              const selected = draft.ratio === ratio;
              return (
                <button
                  key={ratio}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setDraft({ ...draft, ratio })}
                  className={`flex flex-col items-center gap-1 rounded-md border p-2 ${
                    selected ? "border-brand bg-brand-soft" : "border-line-strong hover:border-stone-500"
                  }`}
                >
                  <RatioGlyph ratio={ratio} selected={selected} />
                  <span className="font-mono text-[11px] text-ink-soft">{ratio}</span>
                </button>
              );
            })}
          </div>
          )}

          <div className="mt-3 flex justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded border border-line-strong px-2 py-1 text-xs text-ink-soft hover:border-stone-500"
            >
              Huỷ
            </button>
            <button
              key={nudge}
              type="button"
              onClick={() => {
                onChange(draft);
                setOpen(false);
              }}
              className={`rounded bg-brand px-3 py-1 text-xs font-medium text-on-brand hover:bg-brand-hover ${
                nudge ? "animate-nudge" : ""
              }`}
            >
              OK
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── 2: layer 1 ──────────────────────────────────────────────────────────── */

function ArrangementButton({
  value,
  orientation,
  extended,
  onChange,
}: {
  value: ArrangementId;
  orientation: CoverOrientation;
  extended: boolean;
  onChange: (value: ArrangementId, extended: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draftArrangement, setDraftArrangement] = useState(value);
  const [draftExtended, setDraftExtended] = useState(extended);
  const options = arrangementsFor(orientation);
  const extendable = canExtend(draftArrangement, orientation);
  const kind = cardKindOf(draftArrangement, orientation, draftExtended && extendable);

  const [nudge, setNudge] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  const openPicker = () => {
    if (!claimPopupTurn()) return;
    setDraftArrangement(value);
    setDraftExtended(extended);
    setNudge(0);
    setOpen(true);
  };
  // Same as the shape picker: an unconfirmed choice holds the popup open and flashes OK.
  const tryClose = () => {
    const savedExtended = canExtend(value, orientation) && extended;
    if (draftArrangement !== value || (extendable && draftExtended) !== savedExtended) {
      setNudge((n) => n + 1);
      return false;
    }
    setOpen(false);
    return true;
  };
  usePopupTurn(ref, open, tryClose);

  return (
    <div ref={ref} className="relative flex-1">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? tryClose() : openPicker())}
        className={`flex h-24 w-full flex-col items-center justify-center gap-1 rounded-2xl border bg-surface p-1.5 ${
          open ? "border-brand" : "border-line-strong hover:border-stone-500"
        }`}
      >
        <ArrangementGlyph id={value} selected />
        <span className="text-center text-[10px] leading-tight text-ink-soft">
          {ARRANGEMENTS[value].label}
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Bố cục ảnh"
          className="absolute left-0 top-full z-30 mt-2 w-72 animate-pop-in rounded-2xl border border-line bg-surface p-3 shadow-pop"
        >
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Ảnh nằm ở đâu</p>
          <div className="grid grid-cols-2 gap-2">
            {options.map((id) => {
              const selected = id === draftArrangement;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setDraftArrangement(id)}
                  className={`rounded-md border p-2 text-left ${
                    selected ? "border-brand bg-brand-soft" : "border-line-strong hover:border-stone-500"
                  }`}
                >
                  <ArrangementGlyph id={id} selected={selected} />
                  <span className="mt-1.5 block text-[11px] leading-tight text-ink-soft">
                    {ARRANGEMENTS[id].label}
                  </span>
                </button>
              );
            })}
          </div>

          <label
            className={`mt-3 flex items-start gap-2 text-xs ${
              extendable ? "text-ink-soft" : "text-faint"
            }`}
          >
            <input
              type="checkbox"
              checked={extendable && draftExtended}
              disabled={!extendable}
              onChange={(event) => setDraftExtended(event.target.checked)}
              className="mt-0.5"
            />
            <span>
              Extended width
              <span className="block text-[10px]">
                {extendable
                  ? "Card rộng 120% so với card ngang thường."
                  : "Chỉ áp dụng cho card ngang; bố cục này cho ra card dọc."}
              </span>
            </span>
          </label>

          <div className="mt-3 flex items-center justify-between border-t border-line pt-3">
            <span className="text-[11px] text-muted">
              Loại card: <b>{kind === "doc" ? "Dọc" : kind === "extra" ? "Extra ngang" : "Ngang"}</b>
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded border border-line-strong px-2 py-1 text-xs text-ink-soft hover:border-stone-500"
              >
                Huỷ
              </button>
              <button
                key={nudge}
                type="button"
                onClick={() => {
                  onChange(draftArrangement, extendable && draftExtended);
                  setOpen(false);
                }}
                className={`rounded bg-brand px-3 py-1 text-xs font-medium text-on-brand hover:bg-brand-hover ${
                  nudge ? "animate-nudge" : ""
                }`}
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── 3: property list ────────────────────────────────────────────────────── */

export function PropertyList({
  entries,
  search,
  onSearch,
  selected,
  onSelect,
  buttonGroup,
}: {
  entries: { id: string; name: string; type: string }[];
  search: string;
  onSearch: (value: string) => void;
  selected: string | null;
  onSelect: (id: string) => void;
  /** When set, buttons gather in a group at the bottom, headed by this (the "new button" control). */
  buttonGroup?: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: "zone:tray" });
  const { values, buttons } = splitButtons(entries, (entry) => entry.type);
  const chip = (entry: { id: string; name: string; type: string }) => (
    <TrayChip
      key={entry.id}
      id={entry.id}
      name={entry.name}
      type={entry.type}
      selected={selected === entry.id}
      onSelect={() => onSelect(entry.id)}
    />
  );

  return (
    <div
      ref={setNodeRef}
      className={`flex min-h-0 flex-1 flex-col rounded-2xl border bg-surface p-2 ${
        isOver ? "border-emerald-500 bg-brand-soft" : "border-line"
      }`}
    >
      <div className="relative mb-2">
        <input
          type="search"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder={buttonGroup ? PROPERTY_SEARCH_PLACEHOLDER : "Tìm property"}
          className="w-full rounded-md border border-line-strong py-1.5 pl-2 pr-7 text-xs outline-none focus:border-brand"
        />
        <span aria-hidden className="pointer-events-none absolute right-2 top-1.5 text-faint">
          ⌕
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {values.length === 0 && (buttons.length === 0 || !buttonGroup) && (
          <p className="px-1 py-2 text-[11px] text-faint">Không còn property nào.</p>
        )}
        {values.map(chip)}
        {!buttonGroup && buttons.map(chip)}
        {buttonGroup && (
          <div className="mt-2 flex flex-col gap-1 rounded-xl bg-subtle/70 p-1.5 ring-1 ring-line">
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-[11px] font-medium tracking-wide text-faint uppercase">Nút ({buttons.length})</span>
              {buttonGroup}
            </div>
            {buttons.map(chip)}
          </div>
        )}
      </div>
    </div>
  );
}

function TrayChip({
  id,
  name,
  type,
  selected,
  onSelect,
}: {
  id: string;
  name: string;
  type: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `field:${id}` });

  return (
    <button
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      type="button"
      onClick={onSelect}
      className={`flex w-full cursor-grab items-center gap-1.5 rounded border px-1.5 py-1 text-left text-xs active:cursor-grabbing ${
        selected ? "border-brand bg-brand-soft" : "border-line hover:border-stone-400"
      } ${isDragging ? "opacity-40" : ""}`}
    >
      <span className="text-faint">⠿</span>
      <span className={`min-w-0 flex-1 truncate ${id === TITLE_FIELD_ID ? "font-semibold" : ""}`}>{name}</span>
      <span className="shrink-0 font-mono text-[10px] text-faint">{type}</span>
    </button>
  );
}

/* ── 4: canvas ───────────────────────────────────────────────────────────── */

type CanvasProps = {
  layout: CardLayout;
  coverRatio: string;
  coverUrl: string | null;
  title: string;
  /** The item's page icon, drawn above the text as the Gallery does. */
  icon?: string | null;
  byId: Map<string, EditableCardProperty>;
  /** Raw Notion values by property id. */
  values: Record<string, PagePropertyValue>;
  /** The display config each property is drawn with. */
  configs: Record<string, DisplayConfig>;
  /** What the real renderer needs. Links and buttons it draws are switched off here. */
  context?: RenderContext;
  selected: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  cardKind: CardKind;
  /** Exact card width in px. Without it, a card of `cardKind` on a 340px base. */
  widthOverride?: number;
  /** One line under the card on what its width is based on. */
  widthNote?: string;
  /** Draw fields as the inputs the form will render, not as values. */
  asInputs?: boolean;
  /** The active cover shape is a circle. */
  shapeIsRound?: boolean;
};

/**
 * The card as the Gallery draws it — same paddings, type and value renderer — at the width it
 * really gets. A canvas narrower than that scales the whole card down rather than squeezing
 * it, so the proportions hold. Editing chrome lives in outlines and floating controls, which
 * take no room of their own.
 */
export function CardCanvas(props: CanvasProps) {
  const { layout, coverRatio, coverUrl, cardKind, widthOverride, widthNote, shapeIsRound, icon } = props;
  const spec = ARRANGEMENTS[layout.arrangement];
  const wide: boolean = spec.sideBySide;
  const regions: string[] = [...spec.regions];
  const [frameRef, available] = useContentWidth<HTMLDivElement>();

  const width = widthOverride ?? 340 * CARD_WIDTH_FACTOR[cardKind];
  const scale = available ? Math.min(1, available / width) : 1;

  const cover = spec.cover === "none" ? null : (
    <div
      // As on the Gallery: a top cover stretches across the card, a side one takes its share
      // and keeps to the top so the row cannot stretch its aspect ratio away.
      className={`relative shrink-0 ${wide ? "self-start" : "w-full"}`}
      style={wide ? { width: `${layout.ratio[0]}%` } : undefined}
    >
      <div
        className={`relative overflow-hidden bg-subtle bg-cover bg-center ${shapeIsRound ? "rounded-full" : ""}`}
        style={{
          aspectRatio: coverRatio,
          ...(coverUrl ? { backgroundImage: `url(${JSON.stringify(coverUrl)})` } : {}),
        }}
      >
        <OverlayZone {...props} />
      </div>
    </div>
  );

  return (
    <div ref={frameRef} className="flex w-full flex-col items-center gap-2">
      <div
        className="relative isolate flex shrink-0 flex-col overflow-hidden rounded-card bg-surface shadow-card ring-1 ring-line"
        style={{ width, zoom: scale < 1 ? scale : undefined }}
      >
        {wide ? (
          <>
            <div className="flex">
              {spec.cover === "left" && cover}
              <div className="min-w-0 flex-1 p-3.5">
                <RegionBlock {...props} regionId="main" />
              </div>
              {spec.cover === "right" && cover}
            </div>
            {regions.includes("below") && (
              <div className="px-3.5 pb-3.5">
                <RegionBlock {...props} regionId="below" />
              </div>
            )}
          </>
        ) : (
          <>
            {cover}
            {regions.length > 0 && (
              <div className={`flex flex-col gap-2 ${cover ? "px-3.5 pt-3 pb-3.5" : "p-4"}`}>
                <CardIcon icon={icon ?? null} />
                {regions.map((regionId) => (
                  <div key={regionId}>
                    <RegionBlock {...props} regionId={regionId} />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      {(widthNote || scale < 1) && (
        <p className="text-center text-[11px] text-faint">
          {widthNote}
          {scale < 1 && `${widthNote ? " · " : ""}thu nhỏ còn ${Math.round(scale * 100)}% cho vừa khung`}
        </p>
      )}
    </div>
  );
}

function RegionBlock({ regionId, ...props }: CanvasProps & { regionId: string }) {
  const grid = props.layout.regions[regionId];
  if (!grid) return null;
  return <GridBlock {...props} grid={grid} />;
}

function GridBlock({ grid, ...props }: CanvasProps & { grid: Grid }) {
  return (
    <div
      className="grid h-full gap-x-3 gap-y-1"
      style={{ gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))`, alignContent: grid.align ?? "start" }}
    >
      {grid.boxes.map((box, index) => {
        // The root spans this cell, so rendering its folded child would make CSS Grid
        // place a stray placeholder in the next available slot.
        if (box.mergedInto) return null;
        const { colSpan, rowSpan } = spanOf(grid, index);
        return (
          <BoxSlot
            key={box.id}
            {...props}
            grid={grid}
            box={box}
            index={index}
            colSpan={colSpan}
            rowSpan={rowSpan}
          />
        );
      })}
    </div>
  );
}

function BoxSlot({
  grid,
  box,
  index,
  colSpan,
  rowSpan,
  ...props
}: CanvasProps & {
  grid: Grid;
  box: GridBox;
  index: number;
  colSpan: number;
  rowSpan: number;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `box:${box.id}` });
  const absorbed = grid.boxes.some(
    (other, at) =>
      other.mergedInto &&
      ((other.mergedInto === "left" && at === index + 1) ||
        (other.mergedInto === "up" && at === index + grid.cols)),
  );

  return (
    <div
      ref={setNodeRef}
      style={{
        gridColumn: colSpan > 1 ? `span ${colSpan}` : undefined,
        gridRow: rowSpan > 1 ? `span ${rowSpan}` : undefined,
      }}
      // An outline, not a border: the box outline must not push the card's content around.
      className={`relative min-w-0 rounded-md outline-1 -outline-offset-1 outline-dashed ${
        isOver ? "bg-brand-soft outline-emerald-500" : absorbed ? "outline-line" : "outline-line-strong"
      }`}
    >
      {box.fields.length === 0 ? (
        <span className="block px-1.5 py-1 text-[10px] text-faint">Kéo prop vào</span>
      ) : (
        <FieldList fields={box.fields} {...props} />
      )}
    </div>
  );
}

function OverlayZone(props: CanvasProps) {
  const { setNodeRef, isOver } = useDroppable({ id: "zone:overlay" });
  const empty = props.layout.overlay.length === 0;

  return (
    <div
      ref={setNodeRef}
      // The Gallery's own overlay: a scrim, and its text forced white.
      className={`absolute inset-x-0 bottom-0 z-20 p-2 ${
        empty
          ? ""
          : "bg-gradient-to-t from-black/75 via-black/40 to-transparent [&_dd]:text-white [&_dt]:!text-white/60 [&_p]:!text-white"
      } ${isOver ? "ring-2 ring-emerald-400 ring-inset" : ""}`}
    >
      {empty ? (
        <span className="rounded bg-black/45 px-1.5 py-0.5 text-[10px] text-white/80">
          Đè lên ảnh · tối đa {MAX_OVERLAY_FIELDS}
        </span>
      ) : (
        <FieldList fields={props.layout.overlay} {...props} />
      )}
    </div>
  );
}

/** A box's fields, in the Gallery card's own list. */
function FieldList({ fields, ...props }: CanvasProps & { fields: CardField[] }) {
  return (
    <dl className="flex min-w-0 flex-col gap-1 text-sm text-ink-soft">
      {fields.map((field) => (
        <FieldChip
          key={field.id}
          field={field}
          property={props.byId.get(field.id) ?? null}
          title={props.title}
          value={props.values[field.id]}
          config={props.configs[field.id]}
          context={props.context}
          asInput={props.asInputs}
          selected={props.selected === field.id}
          onSelect={() => props.onSelect(field.id)}
          onRemove={() => props.onRemove(field.id)}
        />
      ))}
    </dl>
  );
}

function FieldChip({
  field,
  property,
  title,
  value,
  config,
  context,
  selected,
  onSelect,
  onRemove,
  asInput,
}: {
  field: CardField;
  property: EditableCardProperty | null;
  title: string;
  value?: PagePropertyValue;
  config?: DisplayConfig;
  context?: RenderContext;
  selected: boolean;
  onSelect: () => void;
  onRemove: () => void;
  /** Preview this field as the input the form will draw, rather than as a value. */
  asInput?: boolean;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `field:${field.id}` });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `before:${field.id}` });

  const isTitle = field.id === TITLE_FIELD_ID;
  if (!isTitle && !property) return null;

  const name = config?.nameOverride?.trim() || property?.notionPropertyName || "";
  // A button has no value of its own to sample — Notion's is an empty shape, and a
  // Hallery-only one has none at all — so it is drawn from that shape either way.
  const shown =
    value ?? (property?.notionPropertyType === "button" ? halleryButtonValue(property.notionPropertyId) : undefined);

  return (
    <div
      ref={setDropRef}
      className={`group/field relative min-w-0 rounded ${
        selected
          ? "outline-2 outline-offset-1 outline-brand"
          : isOver
            ? "outline-2 outline-offset-1 outline-emerald-500"
            : "hover:outline-1 hover:outline-offset-1 hover:outline-line-strong"
      } ${isDragging ? "opacity-40" : ""}`}
    >
      <div
        ref={setNodeRef}
        {...listeners}
        {...attributes}
        onClick={onSelect}
        className="min-w-0 cursor-grab active:cursor-grabbing"
      >
        {asInput ? (
          <div className="flex min-w-0 flex-col gap-1">
            <span className="truncate text-xs text-muted">{isTitle ? "Tiêu đề" : name}</span>
            <span className="block h-8 w-full rounded-lg border border-line-strong bg-canvas" />
          </div>
        ) : isTitle ? (
          <p className="min-w-0 truncate font-medium text-ink" title={title}>
            {title}
          </p>
        ) : (
          <div className="g-row">
            {field.showLabel && (
              <dt className="g-label" title={name}>
                {name}
              </dt>
            )}
            {/* The real renderer, switched off: a link or a button in the preview selects the
                field like anything else instead of opening or running. */}
            <dd className="g-value [&_*]:!pointer-events-none" inert>
              {shown ? <PropertyValue value={shown} displayConfig={config} context={context} /> : <span className="text-faint">—</span>}
            </dd>
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={onRemove}
        aria-label="Bỏ khỏi card"
        className={`absolute -top-1.5 -right-1.5 z-30 size-4 items-center justify-center rounded-full bg-surface text-[9px] leading-none text-muted shadow ring-1 ring-line-strong hover:text-ink ${
          selected ? "flex" : "hidden group-hover/field:flex"
        }`}
      >
        ✕
      </button>
    </div>
  );
}

export { MAX_COLS };
