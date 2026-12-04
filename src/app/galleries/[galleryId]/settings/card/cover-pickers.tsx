"use client";

import {
  ARRANGEMENTS,
  arrangementsFor,
  canExtend,
  cardWidthFactor,
  type ArrangementId,
  type CoverOrientation,
} from "@/lib/card-layout";
import { COVER_RATIOS } from "@/lib/notion-cover";
import { ArrangementGlyph, RatioGlyph } from "./glyphs";

export type CoverShape = { aspect: CoverOrientation; ratio: string };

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

/**
 * The picture's shape, chosen in place: which way it faces, then its ratio (or square /
 * round). Every pick shows on the preview at once — nothing is written until "Lưu bố cục",
 * so there is no separate OK to press.
 */
export function ShapePicker({ shape, onChange }: { shape: CoverShape; onChange: (shape: CoverShape) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-label="Chiều ảnh" className="segmented w-full">
        {ORIENTATIONS.map((option) => {
          const on = option.value === "square" ? isSymmetric(shape.aspect) : shape.aspect === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => {
                if (on) return;
                onChange({ aspect: option.value, ratio: COVER_RATIOS[option.value][0] });
              }}
              className="flex-1 justify-center"
            >
              {option.label}
            </button>
          );
        })}
      </div>
      <div role="radiogroup" aria-label="Tỉ lệ ảnh" className="flex flex-wrap gap-1.5">
        {(isSymmetric(shape.aspect) ? SYMMETRIC_SHAPES.map((entry) => ({ key: entry.value, ratio: "1:1", label: entry.label, round: entry.value === "circle" })) : COVER_RATIOS[shape.aspect].map((ratio) => ({ key: ratio, ratio, label: ratio, round: false }))).map(
          (option) => {
            const on = isSymmetric(shape.aspect) ? shape.aspect === option.key : shape.ratio === option.ratio;
            return (
              <button
                key={option.key}
                type="button"
                role="radio"
                aria-checked={on}
                title={option.label}
                onClick={() =>
                  onChange(
                    isSymmetric(shape.aspect)
                      ? { aspect: option.key as CoverOrientation, ratio: "1:1" }
                      : { aspect: shape.aspect, ratio: option.ratio },
                  )
                }
                className={`flex flex-col items-center gap-1 rounded-xl px-1.5 pt-1.5 pb-1 ring-1 transition-colors ${
                  on ? "bg-brand-soft ring-brand" : "bg-surface ring-line hover:ring-line-strong"
                }`}
              >
                <RatioGlyph ratio={option.ratio} selected={on} round={option.round} small />
                <span className={`font-mono text-[10px] ${on ? "text-brand-ink" : "text-muted"}`}>{option.label}</span>
              </button>
            );
          },
        )}
      </div>
    </div>
  );
}

/**
 * Where the picture sits against the text, chosen in place, with the "wider card" switch for
 * the layouts that are wide anyway. A landscape picture cannot sit beside its text, so only
 * the layouts its shape allows are offered.
 */
export function ArrangementPicker({
  value,
  orientation,
  ratio,
  extended,
  onChange,
  onExtended,
}: {
  value: ArrangementId;
  orientation: CoverOrientation;
  ratio: string;
  extended: boolean;
  onChange: (value: ArrangementId) => void;
  onExtended: (extended: boolean) => void;
}) {
  const options = arrangementsFor(orientation);
  const extendable = canExtend(value, orientation);
  return (
    <div className="flex flex-col gap-2.5">
      <div role="radiogroup" aria-label="Ảnh nằm ở đâu" className="grid grid-cols-3 gap-1.5">
        {options.map((id) => {
          const on = id === value;
          const factor = cardWidthFactor(id, orientation, ratio, false);
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(id)}
              title={factor === 1 ? ARRANGEMENTS[id].label : `${ARRANGEMENTS[id].label} — card hẹp hơn (${Math.round(factor * 100)}%)`}
              className={`flex flex-col items-center gap-1 rounded-xl p-1.5 ring-1 transition-colors ${
                on ? "bg-brand-soft ring-brand" : "bg-surface ring-line hover:ring-line-strong"
              }`}
            >
              <ArrangementGlyph id={id} selected={on} />
              <span className={`text-center text-[10px] leading-tight ${on ? "font-medium text-brand-ink" : "text-muted"}`}>
                {ARRANGEMENTS[id].label}
              </span>
            </button>
          );
        })}
      </div>
      <label className={`flex items-start gap-2 text-xs ${extendable ? "text-ink-soft" : "text-faint"}`}>
        <input
          type="checkbox"
          checked={extendable && extended}
          disabled={!extendable}
          onChange={(event) => onExtended(event.target.checked)}
          className="mt-0.5 size-3.5 accent-brand"
        />
        <span>
          Card rộng hơn (120%)
          <span className="block text-[11px] text-faint">
            {extendable ? "Ít card hơn mỗi hàng, mỗi card rộng hơn." : "Card dọc tự hẹp lại theo tỉ lệ ảnh."}
          </span>
        </span>
      </label>
    </div>
  );
}
