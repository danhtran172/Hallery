/**
 * The shape of a new database: either a native gallery kept in Hallery's own tables, or
 * one created in Notion — the one place Hallery writes Notion schema, and only ever for a
 * database it is making from nothing. Existing Notion databases stay read-only as far as
 * structure goes.
 *
 * Shared by the form (client) and the action (server), so both agree on what is allowed.
 */

/** Column types offered when creating a database: the ones a gallery reads and writes well. */
export const NEW_PROPERTY_TYPES = [
  { type: "files", label: "Ảnh / tệp" },
  { type: "rich_text", label: "Văn bản" },
  { type: "number", label: "Số" },
  { type: "select", label: "Chọn một" },
  { type: "multi_select", label: "Chọn nhiều" },
  { type: "date", label: "Ngày" },
  { type: "checkbox", label: "Checkbox" },
  { type: "url", label: "URL" },
  { type: "email", label: "Email" },
  { type: "phone_number", label: "Số điện thoại" },
  { type: "people", label: "Người" },
] as const;

/**
 * Column types a native gallery (kept in Hallery, not Notion) can be given. No people —
 * there are no Notion users behind it — but the two timestamps, which Hallery fills itself,
 * and Hallery's own kinds: colour, auto key, and a pick from a Category table.
 */
export const NATIVE_PROPERTY_TYPES = [
  { type: "files", label: "Ảnh / tệp" },
  { type: "rich_text", label: "Văn bản" },
  { type: "number", label: "Số" },
  { type: "select", label: "Chọn một" },
  { type: "multi_select", label: "Chọn nhiều" },
  { type: "category", label: "Category" },
  { type: "color", label: "Màu" },
  { type: "date", label: "Ngày" },
  { type: "checkbox", label: "Checkbox" },
  { type: "url", label: "URL" },
  { type: "email", label: "Email" },
  { type: "phone_number", label: "Số điện thoại" },
  { type: "key", label: "Key tự tăng" },
  { type: "created_time", label: "Ngày tạo" },
  { type: "last_edited_time", label: "Sửa lần cuối" },
  { type: "formula", label: "Công thức" },
] as const;

export type NativePropertyType = (typeof NATIVE_PROPERTY_TYPES)[number]["type"];

/** Kinds that only work once set up (which table to pick from), so a new database cannot start with them. */
const NEEDS_SETUP = new Set<string>(["category"]);

/** What kind of table a new native database is: an ordinary one, or a Category table others pick from. */
export type NewDatabaseKind = "table" | "category";

/** The columns a new Category table starts with, after its title. */
export const CATEGORY_TABLE_COLUMNS: NewProperty[] = [
  { name: "Màu", type: "color" },
  { name: "Mô tả", type: "rich_text" },
];

export type NewPropertyType = (typeof NEW_PROPERTY_TYPES)[number]["type"] | NativePropertyType;

export type NewProperty = { name: string; type: NewPropertyType };

/** Where a new database lives: Hallery's own tables, or a Notion page. */
export type NewDatabaseHome = "hallery" | "notion";

export type NewDatabaseInput = {
  home: NewDatabaseHome;
  /** Native only: a Category table is one other tables' Category columns pick from. */
  kind?: NewDatabaseKind;
  /** The Notion page that will hold it; unused when it lives in Hallery. */
  parentPageId: string;
  title: string;
  /** One emoji, or empty for none. */
  icon: string;
  /** Name of the title column — every Notion database has exactly one. */
  titleName: string;
  properties: NewProperty[];
};

export const NEW_DATABASE_DEFAULTS: Pick<NewDatabaseInput, "titleName" | "properties"> = {
  titleName: "Tên",
  properties: [
    { name: "Ảnh", type: "files" },
    { name: "Tags", type: "multi_select" },
  ],
};

const MAX_PROPERTIES = 30;
const KNOWN_TYPES: Record<NewDatabaseHome, Set<string>> = {
  notion: new Set<string>(NEW_PROPERTY_TYPES.map((entry) => entry.type)),
  hallery: new Set<string>(NATIVE_PROPERTY_TYPES.map((entry) => entry.type).filter((type) => !NEEDS_SETUP.has(type))),
};

/** The column types offered for a database going to `home`. */
export function propertyTypesFor(home: NewDatabaseHome): readonly { type: NewPropertyType; label: string }[] {
  return home === "hallery" ? NATIVE_PROPERTY_TYPES.filter((entry) => !NEEDS_SETUP.has(entry.type)) : NEW_PROPERTY_TYPES;
}

/** Trims and checks the input; returns the cleaned input or a Vietnamese reason it can't go. */
export function validateNewDatabase(input: NewDatabaseInput): { ok: true; value: NewDatabaseInput } | { ok: false; error: string } {
  const home: NewDatabaseHome = input.home === "notion" ? "notion" : "hallery";
  const title = input.title.trim().slice(0, 200);
  if (!title) return { ok: false, error: "Đặt tên cho database." };
  if (home === "notion" && !input.parentPageId) return { ok: false, error: "Chọn trang Notion sẽ chứa database." };
  const titleName = input.titleName.trim().slice(0, 100) || "Tên";
  const icon = input.icon.trim();
  // Notion rejects anything that is not a single emoji; a long string is never one.
  if ([...icon].length > 8) return { ok: false, error: "Icon chỉ nhận một emoji." };

  const properties: NewProperty[] = [];
  const seen = new Set([titleName.toLowerCase()]);
  for (const raw of input.properties) {
    const name = raw.name.trim().slice(0, 100);
    if (!name) continue;
    if (!KNOWN_TYPES[home].has(raw.type)) return { ok: false, error: `Kiểu cột “${name}” không hợp lệ.` };
    if (seen.has(name.toLowerCase())) return { ok: false, error: `Tên cột “${name}” bị trùng.` };
    seen.add(name.toLowerCase());
    properties.push({ name, type: raw.type });
  }
  if (properties.length > MAX_PROPERTIES) return { ok: false, error: `Tối đa ${MAX_PROPERTIES} cột khi tạo.` };
  const kind: NewDatabaseKind = home === "hallery" && input.kind === "category" ? "category" : "table";

  return {
    ok: true,
    value: { home, kind, parentPageId: home === "notion" ? input.parentPageId : "", title, icon, titleName, properties },
  };
}

/** The `initial_data_source.properties` body Notion expects for these columns. */
export function notionPropertiesOf(input: NewDatabaseInput) {
  const body: Record<string, Record<string, unknown>> = { [input.titleName]: { title: {} } };
  for (const property of input.properties) {
    body[property.name] =
      property.type === "number"
        ? { number: { format: "number" } }
        : property.type === "select" || property.type === "multi_select"
          ? { [property.type]: { options: [] } }
          : { [property.type]: {} };
  }
  return body;
}
