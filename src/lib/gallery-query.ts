import type { PageObjectResponse } from "@notionhq/client";
import { categoryNames, plainTextValue } from "@/lib/property-text";
import { propertyById } from "@/lib/page-properties";

/**
 * Filter, sort, search and grouping over the rows a Gallery already holds.
 *
 * All of it runs locally rather than as Notion query arguments. Notion could do the work,
 * but every change of a filter would then be a round trip on a ~3 req/s budget, and the
 * grid would stutter on each keystroke. The snapshot walks the cursor to the end (see
 * lib/gallery-notion-cache), so working from it is both instant and complete.
 *
 * State is encoded into the URL so a filtered view can be shared and the back button
 * behaves — the same choice the category axis already made.
 */

type PropertyValue = PageObjectResponse["properties"][string];

/* ── Filters ─────────────────────────────────────────────────────────────── */

export const TEXT_OPERATORS = ["contains", "not_contains", "is", "is_not", "empty", "not_empty"] as const;
export const NUMBER_OPERATORS = ["eq", "ne", "gt", "gte", "lt", "lte", "empty", "not_empty"] as const;
export const SELECT_OPERATORS = ["is", "is_not", "empty", "not_empty"] as const;
export const CHECKBOX_OPERATORS = ["is_checked", "is_unchecked"] as const;
export const DATE_OPERATORS = ["on", "before", "after", "empty", "not_empty"] as const;

export type FilterOperator =
  | (typeof TEXT_OPERATORS)[number]
  | (typeof NUMBER_OPERATORS)[number]
  | (typeof CHECKBOX_OPERATORS)[number]
  | (typeof DATE_OPERATORS)[number];

export type Filter = {
  propertyId: string;
  operator: FilterOperator;
  /** Unused by the empty/checked operators. */
  value?: string;
};

/** Operators that make sense for a property, keyed by its config type. */
export function operatorsFor(configType: string): readonly FilterOperator[] {
  if (configType === "number") return NUMBER_OPERATORS;
  if (configType === "checkbox") return CHECKBOX_OPERATORS;
  if (configType === "date") return DATE_OPERATORS;
  if (
    configType === "select" ||
    configType === "status" ||
    configType === "multi_select" ||
    configType === "category" ||
    configType === "color"
  ) {
    return SELECT_OPERATORS;
  }
  return TEXT_OPERATORS;
}

export const OPERATOR_LABELS: Record<FilterOperator, string> = {
  contains: "chứa",
  not_contains: "không chứa",
  is: "là",
  is_not: "không là",
  empty: "trống",
  not_empty: "có giá trị",
  eq: "=",
  ne: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  is_checked: "đã tick",
  is_unchecked: "chưa tick",
  on: "đúng ngày",
  before: "trước ngày",
  after: "sau ngày",
};

const propertyOf = propertyById;

/** Numeric reading of a value, or null when it has none. Formulas and rollups count. */
function numberOf(value: PropertyValue | undefined): number | null {
  if (!value) return null;
  if (value.type === "number") return value.number;
  if (value.type === "formula" && value.formula.type === "number") return value.formula.number;
  if (value.type === "rollup" && value.rollup.type === "number") return value.rollup.number;
  // Only text can still be read as a number; a date or checkbox rendered as text cannot.
  if (value.type !== "rich_text" && value.type !== "title" && !(value.type === "formula" && value.formula.type === "string")) {
    return null;
  }
  const text = plainTextValue(value).trim();
  if (text === "") return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function isoOf(value: PropertyValue | undefined): string | undefined {
  if (!value) return undefined;
  return value.type === "date"
    ? value.date?.start
    : value.type === "created_time"
      ? value.created_time
      : value.type === "last_edited_time"
        ? value.last_edited_time
        : value.type === "formula" && value.formula.type === "date"
          ? value.formula.date?.start
          : value.type === "rollup" && value.rollup.type === "date"
            ? value.rollup.date?.start
            : undefined;
}

/** Date reading of a value as a timestamp, or null. */
function dateOf(value: PropertyValue | undefined): number | null {
  const iso = isoOf(value);
  if (!iso) return null;
  const time = new Date(iso).getTime();
  return Number.isFinite(time) ? time : null;
}

/**
 * The calendar day a value falls on, as `yyyy-mm-dd`, in the reader's local time.
 *
 * A date-only value already is one. A date-time is converted to local time first: comparing
 * UTC midnights put anything after 17:00 in Vietnam on the following day, so "đúng ngày"
 * and "sau ngày" disagreed with what the card showed.
 */
export function dayKeyOf(iso: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return null;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Comparable strings for a value — several for multi-select, none when empty. */
function stringsOf(value: PropertyValue | undefined): string[] {
  if (!value) return [];
  if (value.type === "multi_select") return value.multi_select.map((option) => option.name);
  if (value.type === "select") return value.select ? [value.select.name] : [];
  if (value.type === "status") return value.status ? [value.status.name] : [];
  // A record in two categories belongs to both, as a multi-select does.
  if ((value as { type: string }).type === "category") return categoryNames(value);
  const text = plainTextValue(value);
  return text === "" ? [] : [text];
}

/** Every distinct value a property takes across the rows — the choices for filtering a Category or colour. */
export function distinctValues(pages: PageObjectResponse[], propertyId: string): string[] {
  const seen = new Set<string>();
  for (const page of pages) for (const value of stringsOf(propertyOf(page, propertyId))) seen.add(value);
  return [...seen].sort((a, b) => a.localeCompare(b, "vi"));
}

/** Case- and accent-insensitive form, so "pokemon" finds "Pokémon" and "do" finds "Đỏ". */
export const fold = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d");

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Operators that compare against nothing, so they apply even with no value entered. */
const VALUELESS_OPERATORS = new Set<FilterOperator>(["empty", "not_empty", "is_checked", "is_unchecked"]);

/**
 * A condition still being written — a property picked, no value yet — narrows nothing.
 * Applying it anyway emptied the whole grid the moment "+ Thêm điều kiện" was pressed.
 */
export function isFilterComplete(filter: Filter): boolean {
  return VALUELESS_OPERATORS.has(filter.operator) || (filter.value ?? "").trim() !== "";
}

export function matchesFilter(page: PageObjectResponse, filter: Filter): boolean {
  if (!isFilterComplete(filter)) return true;
  const value = propertyOf(page, filter.propertyId);
  const strings = stringsOf(value);
  const needle = fold(filter.value ?? "");

  switch (filter.operator) {
    case "empty":
      return strings.length === 0;
    case "not_empty":
      return strings.length > 0;
    case "is_checked":
      return value?.type === "checkbox" ? value.checkbox : false;
    case "is_unchecked":
      return value?.type === "checkbox" ? !value.checkbox : false;
    case "contains":
      return strings.some((entry) => fold(entry).includes(needle));
    case "not_contains":
      return !strings.some((entry) => fold(entry).includes(needle));
    // Equality keeps accents: "Xem" and "Xém" are different options, even if a search for
    // either should find both.
    case "is":
      return strings.some((entry) => sameText(entry, filter.value ?? ""));
    case "is_not":
      return !strings.some((entry) => sameText(entry, filter.value ?? ""));
    default:
      break;
  }

  if (filter.operator === "on" || filter.operator === "before" || filter.operator === "after") {
    const iso = isoOf(value);
    const actual = iso ? dayKeyOf(iso) : null;
    const target = filter.value ? dayKeyOf(filter.value) : null;
    if (actual === null || target === null) return false;
    // yyyy-mm-dd strings order the same way the days do.
    if (filter.operator === "on") return actual === target;
    return filter.operator === "before" ? actual < target : actual > target;
  }

  const actual = numberOf(value);
  const target = Number(filter.value);
  if (actual === null || !Number.isFinite(target)) return false;
  switch (filter.operator) {
    case "eq":
      return actual === target;
    case "ne":
      return actual !== target;
    case "gt":
      return actual > target;
    case "gte":
      return actual >= target;
    case "lt":
      return actual < target;
    case "lte":
      return actual <= target;
    default:
      return true;
  }
}

/* ── Search ──────────────────────────────────────────────────────────────── */

/**
 * Substring match across a property's text form, so a search finds an item by its genre or
 * its studio and not only by its title.
 *
 * `searchable` limits which properties count. A disabled property is meant to read as
 * absent, and a hit on one would surface an item for a reason the reader cannot see
 * anywhere on screen.
 */
export function matchesSearch(
  page: PageObjectResponse,
  query: string,
  searchable?: ReadonlySet<string>,
): boolean {
  const needle = fold(query);
  if (needle === "") return true;
  return Object.values(page.properties).some(
    (value) => (!searchable || searchable.has(value.id)) && fold(plainTextValue(value)).includes(needle),
  );
}

/* ── Sort ────────────────────────────────────────────────────────────────── */

export type SortKey = { propertyId: string; direction: "asc" | "desc" };

/**
 * Moves one entry to another position, shifting the rest along. Kept here rather than in
 * the drag handler so the reordering itself can be reasoned about without a pointer.
 */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/**
 * Orders rows by each key in turn. Numbers and dates compare as themselves; everything else
 * compares as Vietnamese text. Empty values always sink to the bottom rather than sorting as
 * zero or as the empty string, because a blank is missing information, not a small value.
 */
export function sortPages(pages: PageObjectResponse[], keys: SortKey[]): PageObjectResponse[] {
  if (keys.length === 0) return pages;

  // Each page's sort values are read once up front rather than on every comparison — a sort
  // makes n·log n comparisons, and reading a value means formatting it.
  const rows = pages.map((page) => ({
    page,
    values: keys.map((key) => sortValueOf(propertyOf(page, key.propertyId))),
  }));

  rows.sort((left, right) => {
    for (let index = 0; index < keys.length; index += 1) {
      const a = left.values[index];
      const b = right.values[index];
      let comparison: number;

      if (typeof a === "number" && typeof b === "number") {
        comparison = a - b;
      } else if (typeof a === "number" || typeof b === "number") {
        // One side has no comparable value: it sorts last in either direction.
        if (a === "" || b === "") return a === "" ? 1 : -1;
        comparison = typeof a === "number" ? -1 : 1;
      } else {
        if (a === "" || b === "") {
          if (a === b) continue;
          return a === "" ? 1 : -1;
        }
        comparison = collator.compare(a, b);
      }

      if (comparison !== 0) return keys[index].direction === "desc" ? -comparison : comparison;
    }
    return 0;
  });

  return rows.map((row) => row.page);
}

const collator = new Intl.Collator("vi", { numeric: true, sensitivity: "base" });

/** What a value sorts by: a number (numbers, dates, ticks) or text, with "" meaning empty. */
function sortValueOf(value: PropertyValue | undefined): number | string {
  if (value?.type === "checkbox") return value.checkbox ? 1 : 0;
  if (value?.type === "formula" && value.formula.type === "boolean") return value.formula.boolean ? 1 : 0;
  return numberOf(value) ?? dateOf(value) ?? stringsOf(value).join(", ");
}

/* ── Group ───────────────────────────────────────────────────────────────── */

export type PageGroup = { key: string; label: string; pages: PageObjectResponse[] };

export const UNGROUPED_LABEL = "Chưa có";

/**
 * Splits rows into labelled sections. A multi-select item appears under each of its values,
 * because hiding it under only the first would misrepresent the data.
 */
export function groupPages(pages: PageObjectResponse[], propertyId: string): PageGroup[] {
  const groups = new Map<string, PageGroup>();
  const empty: PageObjectResponse[] = [];

  for (const page of pages) {
    const keys = stringsOf(propertyOf(page, propertyId));
    if (keys.length === 0) {
      empty.push(page);
      continue;
    }
    for (const key of keys) {
      const existing = groups.get(key);
      if (existing) existing.pages.push(page);
      else groups.set(key, { key, label: key, pages: [page] });
    }
  }

  const ordered = [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, "vi"));
  if (empty.length) ordered.push({ key: "__none__", label: UNGROUPED_LABEL, pages: empty });
  return ordered;
}

/* ── URL encoding ────────────────────────────────────────────────────────── */

export type GalleryQuery = {
  search: string;
  filters: Filter[];
  sorts: SortKey[];
  groupBy: string | null;
};

export const EMPTY_QUERY: GalleryQuery = { search: "", filters: [], sorts: [], groupBy: null };

/**
 * Filters and sorts travel as JSON.
 *
 * A delimited format looked tidier until Notion property ids turned out to arrive
 * percent-encoded — `M%5BL%7B` for one of them — so hand-rolled encoding decoded twice and
 * silently matched nothing. JSON hands all escaping to URLSearchParams, which is the one
 * layer that already knows how.
 */
export function parseGalleryQuery(params: Record<string, string | string[] | undefined>): GalleryQuery {
  const single = (key: string) => {
    const value = params[key];
    return typeof value === "string" ? value : undefined;
  };

  // Malformed input is dropped rather than thrown: a truncated or hand-edited link should
  // still open the gallery, just with less applied to it.
  const readArray = (raw: string | undefined): unknown[] => {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const filters: Filter[] = [];
  for (const entry of readArray(single("filter"))) {
    if (typeof entry !== "object" || entry === null) continue;
    const { p, o, v } = entry as { p?: unknown; o?: unknown; v?: unknown };
    if (typeof p !== "string" || typeof o !== "string") continue;
    filters.push({ propertyId: p, operator: o as FilterOperator, value: typeof v === "string" ? v : undefined });
  }

  const sorts: SortKey[] = [];
  for (const entry of readArray(single("sort"))) {
    if (typeof entry !== "object" || entry === null) continue;
    const { p, d } = entry as { p?: unknown; d?: unknown };
    if (typeof p !== "string") continue;
    sorts.push({ propertyId: p, direction: d === "desc" ? "desc" : "asc" });
  }

  return {
    search: single("q") ?? "",
    filters,
    sorts,
    groupBy: single("group") || null,
  };
}

export function serializeFilters(filters: Filter[]): string {
  if (filters.length === 0) return "";
  return JSON.stringify(
    filters.map((filter) => ({
      p: filter.propertyId,
      o: filter.operator,
      ...(filter.value ? { v: filter.value } : {}),
    })),
  );
}

export function serializeSorts(sorts: SortKey[]): string {
  if (sorts.length === 0) return "";
  return JSON.stringify(sorts.map((sort) => ({ p: sort.propertyId, d: sort.direction })));
}

/** Everything the toolbar does, in one pass, in the order a reader expects. */
export function applyGalleryQuery(
  pages: PageObjectResponse[],
  query: GalleryQuery,
  searchable?: ReadonlySet<string>,
): PageObjectResponse[] {
  let result = pages;
  if (query.search.trim() !== "") result = result.filter((page) => matchesSearch(page, query.search, searchable));
  for (const filter of query.filters) result = result.filter((page) => matchesFilter(page, filter));
  return sortPages(result, query.sorts);
}

/**
 * The query string to hand an item page so it can find its way back.
 *
 * Opening an item leaves the gallery, and the gallery's whole state lives in its URL — so
 * without carrying it along, the trip back lands on an unfiltered grid and the reader has
 * to rebuild the view they were just looking at. Doubly so after a random pick, which is
 * meant to be a peek inside the current filter.
 */
export const RETURN_PARAM = "back";

export function returnQueryString(params: Record<string, string | string[] | undefined>): string {
  const carried = new URLSearchParams();
  for (const key of ["view", "q", "filter", "sort", "group", "axis", "value", "cardPage"]) {
    const value = params[key];
    if (typeof value === "string" && value !== "") carried.set(key, value);
  }
  return carried.toString();
}

/** Rebuilds the gallery href an item page should return to. */
export function galleryHrefFromReturn(galleryId: string, back: string | string[] | undefined): string {
  const base = `/galleries/${galleryId}`;
  return typeof back === "string" && back !== "" ? `${base}?${back}` : base;
}

export function isQueryActive(query: GalleryQuery): boolean {
  return query.search.trim() !== "" || query.filters.length > 0 || query.sorts.length > 0 || query.groupBy !== null;
}
