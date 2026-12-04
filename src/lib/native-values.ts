/**
 * Values of a native gallery, in Notion's shapes.
 *
 * A native gallery has no Notion behind it, but everything that draws, filters, sorts and
 * edits a gallery speaks Notion's page format. So a native item stores each value exactly
 * as a Notion page would return it, and the writes Hallery already builds for Notion — a
 * `pages.update` property payload — are turned into that stored form here. Nothing in this
 * file touches the database; see native-store.ts for that.
 */

import { randomBytes } from "node:crypto";
import { NATIVE_PROPERTY_TYPES, type NativePropertyType } from "@/lib/new-database";
import { emptyFormula } from "@/lib/formula";
import { parseColorValue } from "@/lib/color-value";
import { DEFAULT_KEY_CONFIG } from "@/lib/key-value";
import { parseCategoryRefConfig } from "@/lib/category-ref";

export { NATIVE_PROPERTY_TYPES, type NativePropertyType };

export type NativeSchemaProperty = {
  id: string;
  name: string;
  type: string;
  /** The type's own part of Notion's schema: `{ options: [...] }` for a select, and so on. */
  config: Record<string, unknown>;
};

export type NativeOption = { id: string; name: string; color: string };

const CREATABLE = new Set<string>(NATIVE_PROPERTY_TYPES.map((entry) => entry.type));

export function isCreatableNativeType(type: string): type is NativePropertyType {
  return CREATABLE.has(type);
}

/** Notion's option colours, handed out in turn to options a write brings into being. */
const OPTION_COLORS = ["blue", "green", "orange", "purple", "pink", "yellow", "red", "brown", "gray"];

/** A property id in the spirit of Notion's: short, and never "title" by accident. */
export function newPropertyId(): string {
  return randomBytes(3).toString("base64url");
}

/** The schema config a freshly created column of `type` starts with. */
export function initialConfig(type: string): Record<string, unknown> {
  if (type === "number") return { format: "number" };
  if (type === "select" || type === "multi_select") return { options: [] };
  if (type === "formula") return { expression: "", hallery: emptyFormula() };
  if (type === "key") return { ...DEFAULT_KEY_CONFIG };
  if (type === "category") return parseCategoryRefConfig({});
  return {};
}

const DEFAULT_ANNOTATIONS = {
  bold: false,
  italic: false,
  strikethrough: false,
  underline: false,
  code: false,
  color: "default",
};

/** Plain text as Notion's rich text response. */
export function richTextValue(content: string, link: string | null = null) {
  return {
    type: "text",
    text: { content, link: link ? { url: link } : null },
    annotations: DEFAULT_ANNOTATIONS,
    plain_text: content,
    href: link,
  };
}

/** What a property holds on an item that has never been given a value for it. */
export function emptyValue(property: NativeSchemaProperty): Record<string, unknown> {
  switch (property.type) {
    case "title":
    case "rich_text":
      return { [property.type]: [] };
    case "multi_select":
    case "files":
    case "people":
      return { [property.type]: [] };
    case "relation":
      return { relation: [], has_more: false };
    case "checkbox":
      return { checkbox: false };
    case "formula":
      return { formula: { type: "string", string: null } };
    case "rollup":
      return { rollup: { type: "array", array: [], function: "show_original" } };
    case "button":
      return { button: {} };
    case "unique_id":
      return { unique_id: { prefix: null, number: null } };
    case "category":
      return { category: [] };
    default:
      return { [property.type]: null };
  }
}

/** Values Notion computes itself; a native item derives them from its own timestamps. */
export function computedValue(
  property: NativeSchemaProperty,
  item: { createdAt: Date; updatedAt: Date },
): Record<string, unknown> | null {
  if (property.type === "created_time") return { created_time: item.createdAt.toISOString() };
  if (property.type === "last_edited_time") return { last_edited_time: item.updatedAt.toISOString() };
  return null;
}

/** Thrown for a write a native gallery cannot take, with words the reader can act on. */
export class NativeWriteError extends Error {}

type Payload = Record<string, unknown>;

/**
 * The text of a rich-text payload. Hallery only ever writes plain text (`{ text: { content } }`
 * parts), so that is what is kept, links included.
 */
function richTextFrom(parts: unknown): ReturnType<typeof richTextValue>[] {
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((part) => {
    const text = (part as { text?: { content?: unknown; link?: { url?: unknown } | null } }).text;
    if (typeof text?.content !== "string" || text.content === "") return [];
    const link = typeof text.link?.url === "string" ? text.link.url : null;
    return [richTextValue(text.content, link)];
  });
}

/**
 * Resolves select-like choices against the property's options. A select or multi-select
 * gains an option the way Notion's does when a page is given a new one; a status does not —
 * Notion refuses that too, since its options sit in groups.
 */
function choose(
  property: NativeSchemaProperty,
  wanted: { id?: unknown; name?: unknown },
  added: NativeOption[],
): NativeOption {
  const options = [...((property.config.options as NativeOption[] | undefined) ?? []), ...added];
  const byId = typeof wanted.id === "string" ? options.find((option) => option.id === wanted.id) : undefined;
  if (byId) return byId;
  const name = typeof wanted.name === "string" ? wanted.name.trim().slice(0, 100) : "";
  if (!name) throw new NativeWriteError(`“${property.name}” nhận một lựa chọn không có tên.`);
  if (name.includes(",") && property.type === "multi_select") {
    throw new NativeWriteError(`Lựa chọn của “${property.name}” không được chứa dấu phẩy.`);
  }
  const byName = options.find((option) => option.name === name);
  if (byName) return byName;
  if (property.type === "status") {
    throw new NativeWriteError(`“${name}” không phải một trạng thái của “${property.name}”.`);
  }
  const option = { id: newPropertyId(), name, color: OPTION_COLORS[options.length % OPTION_COLORS.length] };
  added.push(option);
  return option;
}

function stringOrNull(value: unknown, property: NativeSchemaProperty, max = 2000): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new NativeWriteError(`“${property.name}” nhận một giá trị không hợp lệ.`);
  return value.slice(0, max);
}

/** One file entry of a write, as a stored file. Only links can be stored: uploads become links first. */
function fileFrom(entry: unknown, property: NativeSchemaProperty) {
  const file = entry as { name?: unknown; type?: unknown; external?: { url?: unknown }; file?: { url?: unknown } };
  const url =
    typeof file.external?.url === "string" ? file.external.url : typeof file.file?.url === "string" ? file.file.url : null;
  if (!url) throw new NativeWriteError(`“${property.name}” nhận một tệp không có đường dẫn.`);
  const name = typeof file.name === "string" && file.name ? file.name.slice(0, 100) : url.split("/").pop() || "file";
  return { name, type: "external", external: { url } };
}

/**
 * The stored value a `pages.update`-style payload gives a property, plus any options it
 * brought into being. Throws NativeWriteError for something the property cannot hold.
 */
export function storedValueFrom(
  property: NativeSchemaProperty,
  payload: Payload,
): { value: Record<string, unknown>; newOptions: NativeOption[] } {
  const raw = payload[property.type];
  const newOptions: NativeOption[] = [];
  const done = (value: Record<string, unknown>) => ({ value, newOptions });

  switch (property.type) {
    case "title":
    case "rich_text":
      return done({ [property.type]: richTextFrom(raw) });
    case "number": {
      if (raw === null || raw === undefined) return done({ number: null });
      if (typeof raw !== "number" || !Number.isFinite(raw)) throw new NativeWriteError(`“${property.name}” phải là một số.`);
      return done({ number: raw });
    }
    case "checkbox":
      return done({ checkbox: raw === true });
    case "url":
    case "email":
    case "phone_number":
      return done({ [property.type]: stringOrNull(raw, property) });
    case "date": {
      if (!raw) return done({ date: null });
      const date = raw as { start?: unknown; end?: unknown };
      const start = stringOrNull(date.start, property, 40);
      if (!start) return done({ date: null });
      return done({ date: { start, end: stringOrNull(date.end, property, 40), time_zone: null } });
    }
    case "select":
    case "status":
      return done({ [property.type]: raw ? choose(property, raw as { id?: unknown; name?: unknown }, newOptions) : null });
    case "multi_select": {
      const picked = Array.isArray(raw) ? raw.map((entry) => choose(property, entry, newOptions)) : [];
      return done({ multi_select: [...new Map(picked.map((option) => [option.id, option])).values()] });
    }
    case "files":
      return done({ files: Array.isArray(raw) ? raw.map((entry) => fileFrom(entry, property)) : [] });
    case "relation": {
      const ids = Array.isArray(raw)
        ? raw.flatMap((entry) => (typeof (entry as { id?: unknown }).id === "string" ? [(entry as { id: string }).id] : []))
        : [];
      return done({ relation: [...new Set(ids)].map((id) => ({ id })), has_more: false });
    }
    case "people": {
      const ids = Array.isArray(raw)
        ? raw.flatMap((entry) => (typeof (entry as { id?: unknown }).id === "string" ? [(entry as { id: string }).id] : []))
        : [];
      return done({ people: ids.map((id) => ({ object: "user", id })) });
    }
    case "color": {
      if (raw === null || raw === undefined) return done({ color: null });
      const color = parseColorValue(raw);
      if (!color) throw new NativeWriteError(`“${property.name}” nhận một màu không hợp lệ.`);
      return done({ color });
    }
    case "category": {
      // Only ids are kept; whether they are still categories is checked by the store, which
      // can read the Category table.
      const ids = Array.isArray(raw)
        ? raw.flatMap((entry) => (typeof (entry as { id?: unknown }).id === "string" ? [(entry as { id: string }).id] : []))
        : [];
      const unique = [...new Set(ids)];
      const multiple = parseCategoryRefConfig(property.config).multiple;
      return done({ category: (multiple ? unique.slice(0, 50) : unique.slice(0, 1)).map((id) => ({ id })) });
    }
    default:
      throw new NativeWriteError(`“${property.name}” là property chỉ đọc, không sửa được.`);
  }
}
