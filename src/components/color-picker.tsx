"use client";

import { useRef, useState } from "react";
import { ColorSwatch } from "@/components/color-swatch";
import { Icon } from "@/components/icons";
import {
  BASIC_COLORS,
  MAX_MIX,
  RAINBOW_NAME,
  colorFromText,
  colorLabel,
  colorName,
  colorToText,
  normalizeHex,
  type ColorMode,
  type ColorValue,
} from "@/lib/color-value";
import { useDismiss } from "@/lib/use-dismiss";

const MODES: { value: ColorMode; label: string }[] = [
  { value: "solid", label: "Một màu" },
  { value: "mix", label: "Mix" },
  { value: "rainbow", label: "Cầu vồng" },
];

/**
 * A colour field: the bead and its name in the field; a click opens the twenty colours, a
 * custom one, a mix of two or three, or the rainbow. The form gets one hidden input in the
 * one-string form (`#ff5c5c`, `mix:#a,#b`, `rainbow`), as every other field submits text.
 */
export function ColorPicker({
  name,
  label,
  initial,
  size = "md",
  labelledBy,
  onChange,
}: {
  /** The form field the value is submitted under; none when the caller only listens. */
  name?: string;
  label: string;
  /** The one-string form of the starting value. */
  initial: string;
  size?: "sm" | "md";
  labelledBy?: string;
  onChange?: (text: string) => void;
}) {
  const [value, setValue] = useState<ColorValue | null>(() => colorFromText(initial));
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ColorMode>(() => colorFromText(initial)?.mode ?? "solid");
  // A mix being put together: kept apart from the value until it has two colours.
  const [mixDraft, setMixDraft] = useState<string[]>(() => {
    const start = colorFromText(initial);
    return start?.mode === "mix" ? start.colors : [];
  });
  const [custom, setCustom] = useState("#");
  const wrapRef = useRef<HTMLDivElement>(null);
  useDismiss(wrapRef, open, () => setOpen(false));

  function commit(next: ColorValue | null) {
    setValue(next);
    onChange?.(colorToText(next));
  }

  function pickSolid(hex: string) {
    commit({ mode: "solid", colors: [hex] });
    setOpen(false);
  }

  function toggleMix(hex: string) {
    const next = mixDraft.includes(hex)
      ? mixDraft.filter((entry) => entry !== hex)
      : mixDraft.length >= MAX_MIX
        ? [...mixDraft.slice(1), hex]
        : [...mixDraft, hex];
    setMixDraft(next);
    if (next.length >= 2) commit({ mode: "mix", colors: next });
  }

  const customHex = normalizeHex(custom);
  const current = mode === "mix" ? mixDraft : value?.mode === "solid" ? value.colors : [];

  return (
    <div ref={wrapRef} className="relative">
      {name && <input type="hidden" name={name} value={colorToText(value)} />}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center gap-2 rounded-xl border border-line-strong bg-surface text-left text-ink transition-[border-color,box-shadow] outline-none hover:border-faint focus-visible:border-brand focus-visible:ring-4 focus-visible:ring-brand/15 ${
          size === "sm" ? "min-h-8 rounded-lg px-2 py-1 text-[13px]" : "min-h-10 px-2.5 py-1.5 text-sm"
        } ${open ? "border-brand ring-4 ring-brand/15" : ""}`}
      >
        {value ? (
          <>
            <ColorSwatch value={value} size={size === "sm" ? 16 : 20} title={null} />
            <span className="min-w-0 flex-1 truncate">{colorLabel(value)}</span>
          </>
        ) : (
          <span className="flex-1 px-0.5 text-[13px] text-faint">Chưa chọn màu</span>
        )}
        <Icon name="palette" className="size-4 shrink-0 text-muted" />
      </button>

      {open && (
        <div role="dialog" aria-label={`Chọn màu cho ${label}`} className="popover absolute left-0 top-full z-40 mt-1.5 w-72 p-3">
          <div role="tablist" aria-label="Kiểu màu" className="segmented mb-3 w-full">
            {MODES.map((entry) => (
              <button
                key={entry.value}
                type="button"
                role="tab"
                aria-selected={mode === entry.value}
                onClick={() => setMode(entry.value)}
                className="flex-1 justify-center"
              >
                {entry.label}
              </button>
            ))}
          </div>

          {mode === "rainbow" ? (
            <div className="flex flex-col items-center gap-3 py-2">
              <ColorSwatch value={{ mode: "rainbow", colors: [] }} size={72} />
              <button
                type="button"
                onClick={() => {
                  commit({ mode: "rainbow", colors: [] });
                  setOpen(false);
                }}
                className="btn btn-primary btn-sm"
              >
                <Icon name="check" />
                Dùng màu {RAINBOW_NAME.toLowerCase()}
              </button>
            </div>
          ) : (
            <>
              {mode === "mix" && (
                <div className="mb-3 flex items-center gap-3 rounded-xl bg-subtle px-3 py-2">
                  {mixDraft.length >= 2 ? (
                    <ColorSwatch value={{ mode: "mix", colors: mixDraft }} size={40} />
                  ) : (
                    <span className="size-10 shrink-0 rounded-full border border-dashed border-line-strong" aria-hidden />
                  )}
                  <p className="text-xs text-muted">
                    Chọn 2–{MAX_MIX} màu ({mixDraft.length}/{MAX_MIX}). Hai màu chia đôi vòng tròn, ba màu chia ba.
                  </p>
                </div>
              )}
              <div className="grid grid-cols-5 gap-2">
                {BASIC_COLORS.map((color) => {
                  const chosen = current.includes(color.hex);
                  const order = mode === "mix" ? mixDraft.indexOf(color.hex) : -1;
                  return (
                    <button
                      key={color.hex}
                      type="button"
                      title={color.name}
                      aria-label={color.name}
                      aria-pressed={chosen}
                      onClick={() => (mode === "mix" ? toggleMix(color.hex) : pickSolid(color.hex))}
                      className={`relative grid aspect-square place-items-center rounded-full transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                        chosen ? "ring-2 ring-brand ring-offset-2 ring-offset-surface" : ""
                      }`}
                    >
                      <ColorSwatch value={{ mode: "solid", colors: [color.hex] }} size={34} title={null} />
                      {order >= 0 && (
                        <span className="absolute -top-1 -right-1 grid size-4 place-items-center rounded-full bg-ink text-[10px] font-semibold text-surface">
                          {order + 1}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="mt-3 flex items-center gap-2 border-t border-line pt-3">
                <label className="relative grid size-8 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-full ring-1 ring-line-strong" title="Chọn màu khác">
                  <input
                    type="color"
                    value={customHex ?? "#ffffff"}
                    onChange={(event) => setCustom(event.target.value)}
                    className="absolute inset-0 size-full cursor-pointer opacity-0"
                    aria-label="Bảng màu đầy đủ"
                  />
                  {customHex ? (
                    <ColorSwatch value={{ mode: "solid", colors: [customHex] }} size={32} title={null} />
                  ) : (
                    <Icon name="plus" className="size-4 text-muted" />
                  )}
                </label>
                <input
                  value={custom}
                  onChange={(event) => setCustom(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    // Never submit the form from here: Enter adds the colour.
                    event.preventDefault();
                    if (customHex) (mode === "mix" ? toggleMix : pickSolid)(customHex);
                  }}
                  placeholder="#ff8fab"
                  aria-label="Mã màu khác"
                  className="input input-sm min-w-0 flex-1 font-mono"
                />
                <button
                  type="button"
                  disabled={!customHex}
                  onClick={() => customHex && (mode === "mix" ? toggleMix : pickSolid)(customHex)}
                  className="btn btn-secondary btn-sm shrink-0"
                >
                  {mode === "mix" ? "Thêm" : "Dùng"}
                </button>
              </div>
              {mode === "mix" && mixDraft.some((hex) => !BASIC_COLORS.some((color) => color.hex === hex)) && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {mixDraft
                    .filter((hex) => !BASIC_COLORS.some((color) => color.hex === hex))
                    .map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => toggleMix(hex)}
                        className="inline-flex items-center gap-1 rounded-full bg-subtle py-0.5 pr-1.5 pl-1 text-[11px] text-ink-soft"
                        aria-label={`Bỏ ${colorName(hex)}`}
                      >
                        <ColorSwatch value={{ mode: "solid", colors: [hex] }} size={12} title={null} />
                        {colorName(hex)}
                        <Icon name="x" className="size-3" />
                      </button>
                    ))}
                </div>
              )}
            </>
          )}

          {value && (
            <div className="mt-3 flex justify-end border-t border-line pt-2">
              <button
                type="button"
                onClick={() => {
                  commit(null);
                  setMixDraft([]);
                  setOpen(false);
                }}
                className="btn btn-ghost btn-sm text-muted"
              >
                <Icon name="x" />
                Bỏ màu
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
