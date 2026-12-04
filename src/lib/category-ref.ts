import { parseColorValue, type ColorValue } from "@/lib/color-value";

/**
 * A Category column: a pick of one (or several) records from a Category table — another
 * native gallery whose rows are the categories, with their own colour, description and so on.
 *
 * The column stores only the picked ids. When a record is drawn into the snapshot each id is
 * resolved against the Category table — its name, its colour, and up to two more of its
 * fields the column chose to show — so cards, search, filters and grouping read the names
 * without asking the other table. Changing a category rewrites the tables that point at it.
 */

/** How many of the Category table's fields a column may show beside the name. */
export const MAX_CATEGORY_SHOWN = 2;

export type CategoryRefConfig = {
  /** The Category table's gallery id; "" until chosen. */
  gallery_id: string;
  /** Property ids of the Category table, shown under each choice in the picker. */
  show: string[];
  /** Several categories per record, or one. */
  multiple: boolean;
};

export function parseCategoryRefConfig(raw: unknown): CategoryRefConfig {
  const config = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    gallery_id: typeof config.gallery_id === "string" ? config.gallery_id : "",
    show: Array.isArray(config.show)
      ? [...new Set(config.show.filter((id): id is string => typeof id === "string"))].slice(0, MAX_CATEGORY_SHOWN)
      : [],
    multiple: config.multiple === true,
  };
}

/** One shown field of a category: its column's name and its value as text (or a colour). */
export type CategoryField = { name: string; text: string; color: ColorValue | null };

/** A category as a record carries it once resolved. */
export type CategoryEntry = { id: string; name: string; color: ColorValue | null; fields: CategoryField[] };

/** The resolved entries of a snapshot value, checked. */
export function parseCategoryEntries(raw: unknown): CategoryEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const value = (entry ?? {}) as Record<string, unknown>;
    if (typeof value.id !== "string") return [];
    const fields = Array.isArray(value.fields)
      ? value.fields.flatMap((field) => {
          const f = (field ?? {}) as Record<string, unknown>;
          return typeof f.name === "string" && typeof f.text === "string"
            ? [{ name: f.name, text: f.text, color: parseColorValue(f.color) }]
            : [];
        })
      : [];
    return [
      {
        id: value.id,
        name: typeof value.name === "string" ? value.name : "",
        color: parseColorValue(value.color),
        fields,
      },
    ];
  });
}
