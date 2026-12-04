/**
 * The key property of a native gallery: an automatic code built the way Lark's auto-number
 * builds one — a row of parts, each fixed text, the record's creation date, or the counter.
 *
 *   [text "HD-"] [date yyyyMMdd] [text "-"] [number, 3 digits]   →   HD-20261102-007
 *
 * The counter can start over each day, month or year, so a date in the key and a short
 * number go together. A value keeps its number and the period it was counted in (`scope`),
 * so a changed format can be written again without renumbering anything.
 *
 * Pure: the structure editor previews with it in the browser, the store numbers with it.
 */

export type KeyDateFormat = "yyyyMMdd" | "yyMMdd" | "yyyyMM" | "yyMM" | "yyyy" | "yy" | "MMdd" | "ddMMyy";

export type KeyPart =
  | { kind: "text"; text: string }
  | { kind: "date"; format: KeyDateFormat }
  | { kind: "number"; digits: number };

export type KeyReset = "none" | "day" | "month" | "year";

export type KeyConfig = { parts: KeyPart[]; start: number; reset: KeyReset };

export type KeyValue = { text: string; number: number; scope: string };

export const KEY_DATE_FORMATS: { value: KeyDateFormat; label: string }[] = [
  { value: "yyyyMMdd", label: "20261102" },
  { value: "yyMMdd", label: "261102" },
  { value: "ddMMyy", label: "021126" },
  { value: "yyyyMM", label: "202611" },
  { value: "yyMM", label: "2611" },
  { value: "MMdd", label: "1102" },
  { value: "yyyy", label: "2026" },
  { value: "yy", label: "26" },
];

export const KEY_RESETS: { value: KeyReset; label: string }[] = [
  { value: "none", label: "Không bao giờ" },
  { value: "day", label: "Mỗi ngày" },
  { value: "month", label: "Mỗi tháng" },
  { value: "year", label: "Mỗi năm" },
];

const MAX_PARTS = 8;
const MAX_TEXT = 20;
const DATE_FORMATS = new Set<string>(KEY_DATE_FORMATS.map((entry) => entry.value));
const RESETS = new Set<string>(KEY_RESETS.map((entry) => entry.value));

export const DEFAULT_KEY_CONFIG: KeyConfig = { parts: [{ kind: "number", digits: 3 }], start: 1, reset: "none" };

/** A key config as stored or sent by a form, rebuilt field by field; the default for nonsense. */
export function parseKeyConfig(raw: unknown): KeyConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_KEY_CONFIG;
  const input = raw as { parts?: unknown; start?: unknown; reset?: unknown };
  const parts: KeyPart[] = [];
  let hasNumber = false;
  for (const entry of Array.isArray(input.parts) ? input.parts.slice(0, MAX_PARTS) : []) {
    const part = (entry ?? {}) as Record<string, unknown>;
    if (part.kind === "text" && typeof part.text === "string" && part.text !== "") {
      parts.push({ kind: "text", text: part.text.slice(0, MAX_TEXT) });
    } else if (part.kind === "date" && typeof part.format === "string" && DATE_FORMATS.has(part.format)) {
      parts.push({ kind: "date", format: part.format as KeyDateFormat });
    } else if (part.kind === "number" && !hasNumber) {
      // One counter per key: two would always read the same.
      hasNumber = true;
      const digits = typeof part.digits === "number" ? Math.round(part.digits) : 1;
      parts.push({ kind: "number", digits: Math.min(9, Math.max(1, digits)) });
    }
  }
  if (!hasNumber) parts.push({ kind: "number", digits: 3 });
  const start = typeof input.start === "number" && Number.isFinite(input.start) ? Math.round(input.start) : 1;
  const reset = typeof input.reset === "string" && RESETS.has(input.reset) ? (input.reset as KeyReset) : "none";
  return { parts, start: Math.min(1_000_000_000, Math.max(0, start)), reset };
}

/** The calendar parts of a moment in Vietnam, wherever the code runs. */
function vietnamDay(moment: Date): { y: string; m: string; d: string } {
  const shifted = new Date(moment.getTime() + 7 * 3_600_000);
  return {
    y: String(shifted.getUTCFullYear()),
    m: String(shifted.getUTCMonth() + 1).padStart(2, "0"),
    d: String(shifted.getUTCDate()).padStart(2, "0"),
  };
}

function formatDate(format: KeyDateFormat, moment: Date): string {
  const { y, m, d } = vietnamDay(moment);
  const yy = y.slice(2);
  switch (format) {
    case "yyyyMMdd":
      return `${y}${m}${d}`;
    case "yyMMdd":
      return `${yy}${m}${d}`;
    case "ddMMyy":
      return `${d}${m}${yy}`;
    case "yyyyMM":
      return `${y}${m}`;
    case "yyMM":
      return `${yy}${m}`;
    case "MMdd":
      return `${m}${d}`;
    case "yyyy":
      return y;
    case "yy":
      return yy;
  }
}

/** Which counting period a record created at `moment` belongs to; "" when the count never restarts. */
export function keyScope(config: KeyConfig, moment: Date): string {
  if (config.reset === "none") return "";
  const { y, m, d } = vietnamDay(moment);
  if (config.reset === "year") return y;
  if (config.reset === "month") return `${y}-${m}`;
  return `${y}-${m}-${d}`;
}

/** The key text for a counter value and a creation moment. */
export function formatKey(config: KeyConfig, number: number, moment: Date): string {
  return config.parts
    .map((part) =>
      part.kind === "text"
        ? part.text
        : part.kind === "date"
          ? formatDate(part.format, moment)
          : String(number).padStart(part.digits, "0"),
    )
    .join("");
}

export function makeKey(config: KeyConfig, number: number, moment: Date): KeyValue {
  return { text: formatKey(config, number, moment), number, scope: keyScope(config, moment) };
}

/** A stored key value, or null when the record has none. */
export function parseKeyValue(raw: unknown): KeyValue | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { text?: unknown; number?: unknown; scope?: unknown };
  if (typeof value.text !== "string" || typeof value.number !== "number") return null;
  return { text: value.text, number: value.number, scope: typeof value.scope === "string" ? value.scope : "" };
}

/**
 * Keys for a list of records in creation order — what adding a key column, or renumbering
 * one, gives the records already there. Each period counts from `start` on its own.
 */
export function numberInOrder(config: KeyConfig, created: Date[]): KeyValue[] {
  const next = new Map<string, number>();
  return created.map((moment) => {
    const scope = keyScope(config, moment);
    const number = next.get(scope) ?? config.start;
    next.set(scope, number + 1);
    return makeKey(config, number, moment);
  });
}

/** One line on what a config makes, for the structure list: "HD-20261102-001". */
export function describeKey(config: KeyConfig, moment = new Date()): string {
  return formatKey(config, config.start, moment);
}
