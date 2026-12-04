/**
 * The colour property of a native gallery: one colour, a mix of two or three, or the rainbow.
 *
 * A value is stored as `{ mode, colors }` with colours as `#rrggbb`. Forms, form defaults and
 * "last entered" memories carry it as one short string instead — `#ff5c5c`, `mix:#a,#b[,#c]`,
 * `rainbow` — so it rides through the same plain inputs every other field uses.
 *
 * Pure: drawn by the server, edited in the browser.
 */

export type ColorMode = "solid" | "mix" | "rainbow";

export type ColorValue = { mode: ColorMode; colors: string[] };

/** Twenty bright, light colours — the picker's first page. Names are what search and filters read. */
export const BASIC_COLORS: { hex: string; name: string }[] = [
  { hex: "#ff5c5c", name: "Đỏ" },
  { hex: "#ff8a5b", name: "Cam đỏ" },
  { hex: "#ffa94d", name: "Cam" },
  { hex: "#ffd43b", name: "Vàng" },
  { hex: "#fff3a3", name: "Kem" },
  { hex: "#c0eb75", name: "Chanh" },
  { hex: "#69db7c", name: "Lá" },
  { hex: "#38d9a9", name: "Bạc hà" },
  { hex: "#3bc9db", name: "Ngọc" },
  { hex: "#74c0fc", name: "Trời" },
  { hex: "#4dabf7", name: "Xanh dương" },
  { hex: "#748ffc", name: "Chàm" },
  { hex: "#9775fa", name: "Tím" },
  { hex: "#da77f2", name: "Cà" },
  { hex: "#f783ac", name: "Hồng" },
  { hex: "#ffc2d6", name: "Hồng phấn" },
  { hex: "#ffc9a8", name: "Đào" },
  { hex: "#d0a77b", name: "Nâu" },
  { hex: "#ced4da", name: "Xám" },
  { hex: "#5c636a", name: "Than" },
];

/** The rainbow's stops, in order round the circle. */
export const RAINBOW_STOPS = ["#ff5c5c", "#ffa94d", "#ffd43b", "#69db7c", "#3bc9db", "#4dabf7", "#9775fa", "#f783ac"];

export const RAINBOW_NAME = "Cầu vồng";

/** A mix holds two or three colours, shared equally round the circle. */
export const MAX_MIX = 3;

const HEX = /^#[0-9a-f]{6}$/;

/** `#abc`, `ABCDEF`, `#AbCdEf` → `#abcdef`; anything else → null. */
export function normalizeHex(raw: string): string | null {
  let text = raw.trim().toLowerCase();
  if (!text.startsWith("#")) text = `#${text}`;
  if (/^#[0-9a-f]{3}$/.test(text)) text = `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`;
  return HEX.test(text) ? text : null;
}

const NAMES = new Map(BASIC_COLORS.map((color) => [color.hex, color.name]));

/** A colour's name: the palette's word for it, or its hex code. */
export function colorName(hex: string): string {
  return NAMES.get(hex) ?? hex.toUpperCase();
}

/** The value as words — what search, filters, sorting and grouping read. */
export function colorLabel(value: ColorValue | null): string {
  if (!value) return "";
  if (value.mode === "rainbow") return RAINBOW_NAME;
  return value.colors.map(colorName).join(" + ");
}

/** The value a form or a stored row holds, checked; null for none or nonsense. */
export function parseColorValue(raw: unknown): ColorValue | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { mode?: unknown; colors?: unknown };
  if (value.mode === "rainbow") return { mode: "rainbow", colors: [] };
  const colors = Array.isArray(value.colors)
    ? value.colors.flatMap((entry) => (typeof entry === "string" ? [normalizeHex(entry)] : [])).filter((hex): hex is string => Boolean(hex))
    : [];
  if (value.mode === "mix" && colors.length >= 2) return { mode: "mix", colors: colors.slice(0, MAX_MIX) };
  if (colors.length >= 1) return { mode: "solid", colors: [colors[0]] };
  return null;
}

/** The one-string form: `#ff5c5c`, `mix:#a,#b`, `rainbow`, or "" for none. */
export function colorToText(value: ColorValue | null): string {
  if (!value) return "";
  if (value.mode === "rainbow") return "rainbow";
  if (value.mode === "mix") return `mix:${value.colors.join(",")}`;
  return value.colors[0] ?? "";
}

/** Reads the one-string form back, also accepting a palette name ("Đỏ") typed as a default. */
export function colorFromText(text: string): ColorValue | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "rainbow" || lower === RAINBOW_NAME.toLowerCase()) return { mode: "rainbow", colors: [] };
  if (lower.startsWith("mix:")) {
    return parseColorValue({ mode: "mix", colors: lower.slice(4).split(",").map((part) => part.trim()) });
  }
  const named = BASIC_COLORS.find((color) => color.name.toLowerCase() === lower);
  if (named) return { mode: "solid", colors: [named.hex] };
  const hex = normalizeHex(trimmed);
  return hex ? { mode: "solid", colors: [hex] } : null;
}

/** `#rrggbb` at an opacity — the colours are drawn light and see-through, like tinted glass. */
export function withAlpha(hex: string, alpha: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/** How see-through the fill is: enough colour to read, enough light to feel like glass. */
const FILL_ALPHA = 0.82;

/**
 * The CSS background of a value's circle: a solid fill, equal slices for a mix (½ ½ or
 * ⅓ ⅓ ⅓), or the full wheel for the rainbow — under a soft highlight so it reads as a bead.
 */
export function colorFill(value: ColorValue): string {
  const highlight = "radial-gradient(circle at 32% 28%, rgba(255,255,255,0.7), rgba(255,255,255,0) 52%)";
  if (value.mode === "rainbow") {
    const stops = [...RAINBOW_STOPS, RAINBOW_STOPS[0]].map((hex) => withAlpha(hex, FILL_ALPHA)).join(", ");
    return `${highlight}, conic-gradient(${stops})`;
  }
  if (value.mode === "mix" && value.colors.length > 1) {
    const share = 360 / value.colors.length;
    const slices = value.colors
      .map((hex, index) => `${withAlpha(hex, FILL_ALPHA)} ${index * share}deg ${(index + 1) * share}deg`)
      .join(", ");
    return `${highlight}, conic-gradient(${slices})`;
  }
  return `${highlight}, ${withAlpha(value.colors[0] ?? "#ced4da", FILL_ALPHA)}`;
}

/** A pill's tint for a value — its first colour, faint — so a coloured category reads as one. */
export function colorTint(value: ColorValue | null): { background: string; borderColor: string } | null {
  if (!value) return null;
  if (value.mode === "rainbow") {
    return {
      background: `linear-gradient(90deg, ${RAINBOW_STOPS.map((hex) => withAlpha(hex, 0.22)).join(", ")})`,
      borderColor: withAlpha("#9775fa", 0.35),
    };
  }
  const colors = value.colors.length ? value.colors : ["#ced4da"];
  return {
    background:
      colors.length > 1
        ? `linear-gradient(90deg, ${colors.map((hex) => withAlpha(hex, 0.24)).join(", ")})`
        : withAlpha(colors[0], 0.24),
    borderColor: withAlpha(colors[0], 0.45),
  };
}
