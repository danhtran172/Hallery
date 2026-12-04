/** Notion's option colours as Hallery draws them — one pill look for the card and the pickers. */
export const PILL_COLORS: Record<string, string> = {
  default: "bg-stone-100 text-stone-700",
  gray: "bg-stone-200 text-stone-700",
  brown: "bg-amber-100 text-amber-900",
  orange: "bg-orange-100 text-orange-800",
  yellow: "bg-yellow-100 text-yellow-800",
  green: "bg-emerald-100 text-emerald-800",
  blue: "bg-sky-100 text-sky-800",
  purple: "bg-purple-100 text-purple-800",
  pink: "bg-pink-100 text-pink-800",
  red: "bg-red-100 text-red-800",
};

export const pillColorClass = (color: string | undefined) => PILL_COLORS[color ?? "default"] ?? PILL_COLORS.default;

/** Each option's colour by name, from a select-like property's schema; undefined for any other. */
export function optionColorsOf(schema: { type: string; [key: string]: unknown } | undefined): Record<string, string> | undefined {
  if (schema?.type !== "select" && schema?.type !== "status" && schema?.type !== "multi_select") return undefined;
  const options = (schema[schema.type] as { options?: { name: string; color?: string }[] } | undefined)?.options ?? [];
  return Object.fromEntries(options.map((option) => [option.name, option.color ?? "default"]));
}
