import { randomUUID } from "node:crypto";
import type { GetDataSourceResponse, PageObjectResponse, QueryDataSourceResponse } from "@notionhq/client";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import {
  normalizeNotionId,
  patchGalleryNotionSnapshot,
  removeFromGalleryNotionSnapshot,
  storeNativeSnapshot,
  type GalleryNotionSnapshot,
} from "@/lib/gallery-notion-cache";
import { defaultViewCreate } from "@/lib/gallery-view";
import { defaultFormLayout } from "@/lib/item-fields";
import { parseGalleryConfig } from "@/lib/notion-cover";
import { propertyConfigsCreate } from "@/lib/native-button";
import {
  evaluateFormula,
  formulaOf,
  formulaProblem,
  formulaResponse,
  formulaToText,
  renamePropInFormula,
  toText,
  type FormulaDoc,
} from "@/lib/formula";
import { colorLabel, parseColorValue } from "@/lib/color-value";
import { keyScope, makeKey, numberInOrder, parseKeyConfig, parseKeyValue, type KeyConfig } from "@/lib/key-value";
import { MAX_CATEGORY_SHOWN, parseCategoryRefConfig, type CategoryEntry } from "@/lib/category-ref";
import {
  NativeWriteError,
  computedValue,
  emptyValue,
  initialConfig,
  isCreatableNativeType,
  newPropertyId,
  richTextValue,
  storedValueFrom,
  type NativeOption,
  type NativeSchemaProperty,
} from "@/lib/native-values";

/*
 * Native galleries: records kept in Hallery's own tables instead of a Notion database.
 *
 * The rows here are the data. Every reader, though, goes through the same stored snapshot a
 * Notion gallery has (gallery-notion-cache.ts), so the snapshot is built from these rows in
 * Notion's response shapes — a data source for the schema, page objects for the items — and
 * rewritten on each write. Drawing, filtering, sorting, search and the editors need no
 * second path. The snapshot is only a copy: lost or unreadable, it is rebuilt from the rows.
 */

type GalleryIdentity = {
  id: string;
  name: string;
  icon: string | null;
  notionDatabaseId: string;
  notionDataSourceId: string;
  createdAt: Date;
  updatedAt: Date;
  workspaceId: string;
  displayConfig: string;
};

const GALLERY_SELECT = {
  id: true,
  name: true,
  icon: true,
  notionDatabaseId: true,
  notionDataSourceId: true,
  createdAt: true,
  updatedAt: true,
  workspaceId: true,
  displayConfig: true,
} as const;

/** True for a gallery other tables' Category columns pick from. */
export function isCategoryTable(gallery: { displayConfig: string }): boolean {
  return parseGalleryConfig(gallery.displayConfig).categoryTable === true;
}

type ItemRow = {
  id: string;
  properties: Prisma.JsonValue;
  icon: Prisma.JsonValue | null;
  cover: Prisma.JsonValue | null;
  contentImage: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** Nobody in particular: native records have no Notion users behind them. */
const NOBODY = { object: "user", id: "00000000-0000-0000-0000-000000000000" };

function schemaOf(row: { id: string; name: string; type: string; config: Prisma.JsonValue }): NativeSchemaProperty {
  const config = row.config && typeof row.config === "object" && !Array.isArray(row.config) ? row.config : {};
  return { id: row.id, name: row.name, type: row.type, config: config as Record<string, unknown> };
}

async function loadSchema(galleryId: string): Promise<NativeSchemaProperty[]> {
  const rows = await db.nativeProperty.findMany({ where: { galleryId }, orderBy: { sortOrder: "asc" } });
  return rows.map(schemaOf);
}

function valuesOf(item: Pick<ItemRow, "properties">): Record<string, Record<string, unknown>> {
  const raw = item.properties;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, Record<string, unknown>>) : {};
}

/** The gallery's schema as Notion's data source response. */
export function buildDataSource(gallery: GalleryIdentity, schema: NativeSchemaProperty[]): GetDataSourceResponse {
  return {
    object: "data_source",
    id: gallery.notionDataSourceId,
    title: [richTextValue(gallery.name)],
    description: [],
    icon: gallery.icon ? { type: "emoji", emoji: gallery.icon } : null,
    cover: null,
    properties: Object.fromEntries(
      schema.map((property) => [
        property.name,
        { id: property.id, name: property.name, description: "", type: property.type, [property.type]: property.config },
      ]),
    ),
    parent: { type: "database_id", database_id: gallery.notionDatabaseId },
    database_parent: { type: "workspace", workspace: true },
    created_time: gallery.createdAt.toISOString(),
    last_edited_time: gallery.updatedAt.toISOString(),
    created_by: NOBODY,
    last_edited_by: NOBODY,
    archived: false,
    in_trash: false,
    is_inline: false,
    url: "",
    public_url: null,
  } as unknown as GetDataSourceResponse;
}

/* ---------- Category columns: resolving picks against their Category table ---------- */

/** A Category table as the columns pointing at it read it: its columns and live records. */
type CategoryTable = { schema: NativeSchemaProperty[]; items: Map<string, ItemRow> };

/** Resolves picked ids to categories; one per write or rebuild, remembering what it worked out. */
export type CategoryResolver = (property: NativeSchemaProperty, ids: string[]) => CategoryEntry[];

const NO_CATEGORIES: CategoryResolver = () => [];

function categoryTargets(schema: NativeSchemaProperty[]): string[] {
  const ids = schema
    .filter((property) => property.type === "category")
    .map((property) => parseCategoryRefConfig(property.config).gallery_id)
    .filter(Boolean);
  return [...new Set(ids)];
}

/** The Category tables a schema's Category columns point at, read in one round. */
async function loadCategoryTables(galleryIds: string[]): Promise<Map<string, CategoryTable>> {
  if (galleryIds.length === 0) return new Map();
  const [galleries, properties, items] = await Promise.all([
    db.gallery.findMany({ where: { id: { in: galleryIds }, deletedAt: null, source: "native" }, select: { id: true } }),
    db.nativeProperty.findMany({ where: { galleryId: { in: galleryIds } }, orderBy: { sortOrder: "asc" } }),
    db.nativeItem.findMany({
      where: { galleryId: { in: galleryIds }, deletedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  ]);
  const tables = new Map<string, CategoryTable>();
  for (const { id } of galleries) {
    tables.set(id, {
      schema: properties.filter((property) => property.galleryId === id).map(schemaOf),
      items: new Map(items.filter((item) => item.galleryId === id).map((item) => [item.id, item])),
    });
  }
  return tables;
}

const plainOf = (parts: unknown) =>
  Array.isArray(parts) ? parts.map((part) => (part as { plain_text?: string }).plain_text ?? "").join("") : "";

/** One category, with the fields a column shows of it. */
function categoryEntry(table: CategoryTable, item: ItemRow, show: string[]): CategoryEntry {
  const values = valuesOf(item);
  const title = table.schema.find((property) => property.type === "title");
  const colorProperty = table.schema.find((property) => property.type === "color");
  const record = { values, createdAt: item.createdAt, updatedAt: item.updatedAt };
  const fields = show.flatMap((id) => {
    const property = table.schema.find((entry) => entry.id === id);
    if (!property || property.type === "title") return [];
    if (property.type === "color") {
      const color = parseColorValue(values[id]?.color);
      return [{ name: property.name, text: colorLabel(color), color }];
    }
    // Read through the formula engine, which already knows how every type reads as text.
    const { value } = evaluateFormula({ v: 1, vars: [], result: { k: "prop", id } }, table.schema, record);
    return [{ name: property.name, text: toText(value), color: null }];
  });
  return {
    id: item.id,
    name: (title ? plainOf(values[title.id]?.title) : "") || "Không tên",
    color: colorProperty ? parseColorValue(values[colorProperty.id]?.color) : null,
    fields,
  };
}

function makeCategoryResolver(tables: Map<string, CategoryTable>): CategoryResolver {
  if (tables.size === 0) return NO_CATEGORIES;
  const memo = new Map<string, CategoryEntry | null>();
  return (property, ids) => {
    const config = parseCategoryRefConfig(property.config);
    const table = tables.get(config.gallery_id);
    if (!table) return [];
    const picked = config.multiple ? ids : ids.slice(0, 1);
    return picked.flatMap((id) => {
      const key = `${property.id}\u0000${id}`;
      if (!memo.has(key)) {
        const item = table.items.get(id);
        memo.set(key, item ? categoryEntry(table, item, config.show) : null);
      }
      const entry = memo.get(key);
      return entry ? [entry] : [];
    });
  };
}

/** A resolver for a schema's Category columns — free when it has none. */
async function categoryResolverFor(schema: NativeSchemaProperty[]): Promise<CategoryResolver> {
  const targets = categoryTargets(schema);
  return targets.length ? makeCategoryResolver(await loadCategoryTables(targets)) : NO_CATEGORIES;
}

const storedCategoryIds = (stored: Record<string, unknown> | undefined): string[] =>
  Array.isArray(stored?.category)
    ? (stored.category as unknown[]).flatMap((entry) =>
        typeof (entry as { id?: unknown }).id === "string" ? [(entry as { id: string }).id] : [],
      )
    : [];

/** One record as a Notion page object. Values it was never given read as empty. */
export function buildPage(
  gallery: GalleryIdentity,
  schema: NativeSchemaProperty[],
  item: ItemRow,
  categories: CategoryResolver = NO_CATEGORIES,
): PageObjectResponse {
  const stored = valuesOf(item);
  // What formulas read: the stored values, with each category's name filled in.
  const values = { ...stored };
  for (const property of schema) {
    if (property.type !== "category") continue;
    values[property.id] = { type: "category", category: categories(property, storedCategoryIds(stored[property.id])) };
  }
  const properties: Record<string, unknown> = {};
  for (const property of schema) {
    const own = values[property.id];
    const value =
      computedValue(property, item) ??
      formulaValue(property, schema, values, item) ??
      (property.type === "category"
        ? { ...own, gallery_id: parseCategoryRefConfig(property.config).gallery_id }
        : own && own.type === property.type
          ? own
          : { type: property.type, ...emptyValue(property) });
    properties[property.name] = { ...value, id: property.id, type: property.type };
  }
  return {
    object: "page",
    id: item.id,
    created_time: item.createdAt.toISOString(),
    last_edited_time: item.updatedAt.toISOString(),
    created_by: NOBODY,
    last_edited_by: NOBODY,
    cover: item.cover ?? null,
    icon: item.icon ?? null,
    parent: { type: "data_source_id", data_source_id: gallery.notionDataSourceId, database_id: gallery.notionDatabaseId },
    archived: false,
    in_trash: false,
    is_locked: false,
    properties,
    url: "",
    public_url: null,
    // Not Notion's: the native stand-in for the first image in a page's body.
    hallery_content_image: item.contentImage,
  } as unknown as PageObjectResponse;
}

/**
 * A Hallery formula's result for one record, worked out from its other values whenever the
 * record is drawn into the snapshot. Null for a formula converted from Notion: that one keeps
 * the value it had, frozen.
 */
function formulaValue(
  property: NativeSchemaProperty,
  schema: NativeSchemaProperty[],
  values: Record<string, Record<string, unknown>>,
  item: Pick<ItemRow, "createdAt" | "updatedAt">,
): Record<string, unknown> | null {
  if (property.type !== "formula") return null;
  const doc = formulaOf(property.config);
  if (!doc) return null;
  const { value } = evaluateFormula(doc, schema, { values, createdAt: item.createdAt, updatedAt: item.updatedAt }, property.id);
  return { formula: formulaResponse(value) };
}

/** Native records come newest first, as a fresh gallery would expect. */
const ITEM_ORDER = [{ createdAt: "desc" as const }, { id: "asc" as const }];

/** Builds the snapshot again from the rows and stores it. */
export async function rebuildNativeSnapshot(galleryId: string): Promise<GalleryNotionSnapshot> {
  const [gallery, schema, items] = await Promise.all([
    db.gallery.findUniqueOrThrow({ where: { id: galleryId }, select: GALLERY_SELECT }),
    loadSchema(galleryId),
    db.nativeItem.findMany({ where: { galleryId, deletedAt: null }, orderBy: ITEM_ORDER }),
  ]);
  const categories = await categoryResolverFor(schema);
  const queryRes = {
    object: "list",
    results: items.map((item) => buildPage(gallery, schema, item, categories)),
    next_cursor: null,
    has_more: false,
    type: "page_or_data_source",
    page_or_data_source: {},
  } as unknown as QueryDataSourceResponse;
  return storeNativeSnapshot(galleryId, buildDataSource(gallery, schema), queryRes);
}

/** Puts a written record into the snapshot, or rebuilds it when a patch cannot land. */
async function syncSnapshot(
  gallery: { id: string; displayConfig: string },
  page: PageObjectResponse | null,
  schemaChanged: boolean,
  removedId?: string,
) {
  const galleryId = gallery.id;
  let done = false;
  if (!schemaChanged) {
    done = page
      ? await patchGalleryNotionSnapshot(galleryId, page)
      : removedId
        ? await removeFromGalleryNotionSnapshot(galleryId, removedId)
        : false;
  }
  if (!done) await rebuildNativeSnapshot(galleryId);
  await rebuildCategoryDependents(gallery);
}

/**
 * Rebuilds the galleries whose Category columns point at this one: their snapshots carry its
 * names and colours, so a renamed or recoloured category must reach them. Free for a gallery
 * that is not a Category table — only those can be pointed at.
 */
async function rebuildCategoryDependents(gallery: { id: string; displayConfig: string }) {
  if (!isCategoryTable(gallery)) return;
  const rows = await db.nativeProperty.findMany({
    where: { type: "category", config: { path: ["gallery_id"], equals: gallery.id } },
    select: { galleryId: true },
  });
  for (const galleryId of new Set(rows.map((row) => row.galleryId))) {
    await rebuildNativeSnapshot(galleryId).catch((error) => console.error("Category dependent rebuild failed", error));
  }
}

/** Refuses picks that are not (or no longer) records of the column's Category table. */
function checkCategoryPicks(
  schema: NativeSchemaProperty[],
  values: Record<string, Record<string, unknown>>,
  written: Record<string, unknown>,
  categories: CategoryResolver,
) {
  for (const key of Object.keys(written)) {
    const property = findProperty(schema, key);
    if (property?.type !== "category") continue;
    const ids = storedCategoryIds(values[property.id]);
    if (ids.length && !parseCategoryRefConfig(property.config).gallery_id) {
      throw new NativeWriteError(`Cột “${property.name}” chưa chọn bảng Category — chọn ở Cấu trúc trước.`);
    }
    if (categories(property, ids).length !== ids.length) {
      throw new NativeWriteError(`Một category đã chọn ở “${property.name}” không còn tồn tại — tải lại rồi chọn lại.`);
    }
  }
}

/** What a write to a native record may carry — the parts of Notion's page write Hallery uses. */
export type NativePageWrite = {
  /** Keyed by property id or name, each value in Notion's `pages.update` shape. */
  properties?: Record<string, unknown>;
  cover?: unknown;
  icon?: unknown;
  /** The record's picture where a Notion page would have its first body image. */
  contentImage?: string | null;
};

/** A cover or icon as written (Notion's request shape) to how a page returns it. */
function mediaFrom(value: unknown, what: string): Prisma.InputJsonValue | null {
  if (value === null || value === undefined) return null;
  const media = value as { type?: string; external?: { url?: unknown }; emoji?: unknown };
  if (media.type === "emoji" && typeof media.emoji === "string") return { type: "emoji", emoji: media.emoji };
  if (typeof media.external?.url === "string") return { type: "external", external: { url: media.external.url } };
  throw new NativeWriteError(`Không lưu được ${what} này.`);
}

/** The id a property is addressed by in a write: Notion takes an id or a name. */
function findProperty(schema: NativeSchemaProperty[], key: string): NativeSchemaProperty | undefined {
  return schema.find((property) => property.id === key) ?? schema.find((property) => property.name === key);
}

/**
 * Applies a property payload to a record's values. Returns the options that payload brought
 * into being, by property, so the schema can learn them.
 */
function applyProperties(
  schema: NativeSchemaProperty[],
  values: Record<string, Record<string, unknown>>,
  payload: Record<string, unknown>,
): Map<string, NativeOption[]> {
  const added = new Map<string, NativeOption[]>();
  for (const [key, raw] of Object.entries(payload)) {
    const property = findProperty(schema, key);
    if (!property) throw new NativeWriteError("Một property trong form không còn tồn tại — tải lại trang rồi thử lại.");
    const { value, newOptions } = storedValueFrom(property, (raw ?? {}) as Record<string, unknown>);
    values[property.id] = { type: property.type, ...value };
    if (newOptions.length) {
      // Kept on the property for the next payload in this write too, so two values naming
      // the same new option do not make it twice.
      property.config = { ...property.config, options: [...((property.config.options as NativeOption[]) ?? []), ...newOptions] };
      added.set(property.id, [...(added.get(property.id) ?? []), ...newOptions]);
    }
  }
  return added;
}

function optionUpdates(galleryId: string, schema: NativeSchemaProperty[], added: Map<string, NativeOption[]>) {
  return [...added.keys()].map((id) => {
    const property = schema.find((entry) => entry.id === id)!;
    return db.nativeProperty.update({
      where: { galleryId_id: { galleryId, id } },
      data: { config: property.config as Prisma.InputJsonValue },
    });
  });
}

async function identity(galleryId: string): Promise<GalleryIdentity> {
  return db.gallery.findUniqueOrThrow({ where: { id: galleryId }, select: GALLERY_SELECT });
}

/** The gallery's schema as Notion's data source response, read from the rows. */
export async function nativeDataSource(galleryId: string): Promise<GetDataSourceResponse> {
  const [gallery, schema] = await Promise.all([identity(galleryId), loadSchema(galleryId)]);
  return buildDataSource(gallery, schema);
}

/** A record as a page, or null when it is not in this gallery (or was deleted). */
export async function nativeRetrievePage(galleryId: string, pageId: string): Promise<PageObjectResponse | null> {
  const [gallery, schema, item] = await Promise.all([
    identity(galleryId),
    loadSchema(galleryId),
    db.nativeItem.findUnique({ where: { galleryId_id: { galleryId, id: normalizeNotionId(pageId) } } }),
  ]);
  if (!item || item.deletedAt) return null;
  return buildPage(gallery, schema, item, await categoryResolverFor(schema));
}

/** Writes values (and a cover, icon or picture) into one record and returns it as a page. */
export async function nativeUpdatePage(galleryId: string, pageId: string, write: NativePageWrite): Promise<PageObjectResponse> {
  const id = normalizeNotionId(pageId);
  const [gallery, schema, item] = await Promise.all([
    identity(galleryId),
    loadSchema(galleryId),
    db.nativeItem.findUnique({ where: { galleryId_id: { galleryId, id } } }),
  ]);
  if (!item || item.deletedAt) throw new NativeWriteError("Item này đã bị xoá nên không lưu được.");

  const categories = await categoryResolverFor(schema);
  const values = { ...valuesOf(item) };
  const added = applyProperties(schema, values, write.properties ?? {});
  checkCategoryPicks(schema, values, write.properties ?? {}, categories);
  const data: Prisma.NativeItemUpdateInput = { properties: values as Prisma.InputJsonValue };
  if (write.cover !== undefined) data.cover = mediaFrom(write.cover, "ảnh bìa") ?? Prisma.DbNull;
  if (write.icon !== undefined) data.icon = mediaFrom(write.icon, "icon") ?? Prisma.DbNull;
  if (write.contentImage !== undefined) data.contentImage = write.contentImage;

  const [updated] = await db.$transaction([
    db.nativeItem.update({ where: { galleryId_id: { galleryId, id } }, data }),
    ...optionUpdates(galleryId, schema, added),
  ]);
  const page = buildPage(gallery, schema, updated, categories);
  await syncSnapshot(gallery, page, added.size > 0);
  return page;
}

/** The next number of each auto-numbered (unique id) property, for a record being added. */
async function nextUniqueIds(galleryId: string, schema: NativeSchemaProperty[]) {
  const values: Record<string, Record<string, unknown>> = {};
  for (const property of schema.filter((entry) => entry.type === "unique_id")) {
    const rows = await db.$queryRaw<{ max: number | null }[]>`
      SELECT max((properties -> ${property.id} -> 'unique_id' ->> 'number')::int) AS max
      FROM "NativeItem" WHERE "galleryId" = ${galleryId}`;
    const prefix = (property.config.prefix as string | null | undefined) ?? null;
    values[property.id] = { type: "unique_id", unique_id: { prefix, number: (rows[0]?.max ?? 0) + 1 } };
  }
  return values;
}

/**
 * The next key of each key column, for a record created at `moment`: one past the highest
 * number already given in the same counting period. Deleted records count too, so a key is
 * never handed out twice.
 */
async function nextKeys(galleryId: string, schema: NativeSchemaProperty[], moment: Date) {
  const values: Record<string, Record<string, unknown>> = {};
  for (const property of schema.filter((entry) => entry.type === "key")) {
    const config = parseKeyConfig(property.config);
    const scope = keyScope(config, moment);
    const rows = await db.$queryRaw<{ max: number | null }[]>`
      SELECT max((properties -> ${property.id} -> 'key' ->> 'number')::int) AS max
      FROM "NativeItem"
      WHERE "galleryId" = ${galleryId} AND coalesce(properties -> ${property.id} -> 'key' ->> 'scope', '') = ${scope}`;
    const highest = rows[0]?.max ?? null;
    const number = highest === null ? config.start : Math.max(config.start, highest + 1);
    values[property.id] = { type: "key", key: makeKey(config, number, moment) };
  }
  return values;
}

/** Adds a record and returns it as a page. */
export async function nativeCreatePage(galleryId: string, write: NativePageWrite): Promise<PageObjectResponse> {
  const [gallery, schema] = await Promise.all([identity(galleryId), loadSchema(galleryId)]);
  // One moment for the record's creation time and for the date its keys carry.
  const now = new Date();
  const [uniqueIds, keys, categories] = await Promise.all([
    nextUniqueIds(galleryId, schema),
    nextKeys(galleryId, schema, now),
    categoryResolverFor(schema),
  ]);
  const values = { ...uniqueIds, ...keys };
  const added = applyProperties(schema, values, write.properties ?? {});
  checkCategoryPicks(schema, values, write.properties ?? {}, categories);
  const [created] = await db.$transaction([
    db.nativeItem.create({
      data: {
        galleryId,
        id: randomUUID(),
        properties: values as Prisma.InputJsonValue,
        cover: mediaFrom(write.cover, "ảnh bìa") ?? Prisma.DbNull,
        icon: mediaFrom(write.icon, "icon") ?? Prisma.DbNull,
        contentImage: write.contentImage ?? null,
        createdAt: now,
      },
    }),
    ...optionUpdates(galleryId, schema, added),
  ]);
  const page = buildPage(gallery, schema, created, categories);
  await syncSnapshot(gallery, page, added.size > 0);
  return page;
}

/**
 * Takes a record out of the gallery. Kept in the table, marked deleted, so a mistake can
 * still be undone by hand; nothing in Hallery shows it again.
 */
export async function nativeDeletePage(galleryId: string, pageId: string): Promise<void> {
  const id = normalizeNotionId(pageId);
  const { count } = await db.nativeItem.updateMany({
    where: { galleryId, id, deletedAt: null },
    data: { deletedAt: new Date() },
  });
  if (count === 0) throw new NativeWriteError("Item này không còn tồn tại.");
  await syncSnapshot(await identity(galleryId), null, false, id);
  await db.coverPosition.deleteMany({ where: { galleryId, notionPageId: id } });
}

/* ---------- Schema: a native gallery's columns are Hallery's to change ---------- */

export type NewNativeColumn = { name: string; type: string };

/** A native gallery made from nothing: its columns, its first view, and an empty snapshot. */
export async function createNativeGallery(options: {
  workspaceId: string;
  name: string;
  icon: string | null;
  titleName: string;
  columns: NewNativeColumn[];
  parentGalleryId: string | null;
  displayConfig?: string;
  /** Other tables' Category columns may pick from this one. */
  categoryTable?: boolean;
}): Promise<{ id: string }> {
  const used = new Set(["title"]);
  const schema: NativeSchemaProperty[] = [{ id: "title", name: options.titleName, type: "title", config: {} }];
  for (const column of options.columns) {
    let id = newPropertyId();
    while (used.has(id)) id = newPropertyId();
    used.add(id);
    schema.push({ id, name: column.name, type: column.type, config: initialConfig(column.type) });
  }

  const gallery = await db.gallery.create({
    data: {
      workspaceId: options.workspaceId,
      source: "native",
      // Ids in Notion's format, so everything keyed by them treats this gallery like any other.
      notionDatabaseId: randomUUID(),
      notionDataSourceId: randomUUID(),
      name: options.name,
      icon: options.icon,
      parentGalleryId: options.parentGalleryId,
      ...(options.displayConfig ? { displayConfig: options.displayConfig } : {}),
      views: defaultViewCreate(),
      propertyConfigs: propertyConfigsCreate(Object.fromEntries(schema.map((property) => [property.name, property]))),
      nativeProperties: {
        create: schema.map((property, index) => ({
          id: property.id,
          name: property.name,
          type: property.type,
          config: property.config as Prisma.InputJsonValue,
          sortOrder: index,
        })),
      },
    },
    select: {
      id: true,
      displayConfig: true,
      views: { select: { id: true, layoutConfig: true } },
      propertyConfigs: true,
    },
  });
  // A base made from nothing has nothing in it yet, so its "Thêm item" form starts filled
  // with its columns instead of asking to be set up first.
  const config = parseGalleryConfig(gallery.displayConfig);
  config.formCard = defaultFormLayout(gallery, gallery.propertyConfigs);
  if (options.categoryTable) config.categoryTable = true;
  await db.gallery.update({ where: { id: gallery.id }, data: { displayConfig: JSON.stringify(config) } });
  await rebuildNativeSnapshot(gallery.id);
  return { id: gallery.id };
}

/**
 * Makes a native gallery a Category table, or an ordinary one again. A table some Category
 * column still points at stays one: those columns would otherwise point at nothing.
 */
export async function setCategoryTable(galleryId: string, on: boolean): Promise<void> {
  const gallery = await db.gallery.findUniqueOrThrow({ where: { id: galleryId }, select: { displayConfig: true } });
  if (!on) {
    const users = await db.nativeProperty.findMany({
      where: { type: "category", config: { path: ["gallery_id"], equals: galleryId } },
      select: { name: true, gallery: { select: { name: true } } },
      take: 3,
    });
    if (users.length) {
      const names = users.map((user) => `“${user.name}” của ${user.gallery.name}`).join(", ");
      throw new NativeWriteError(`Bảng này đang được dùng làm Category (${names}). Đổi các cột đó trước.`);
    }
  }
  const config = parseGalleryConfig(gallery.displayConfig);
  if (on) config.categoryTable = true;
  else delete config.categoryTable;
  await db.gallery.update({ where: { id: galleryId }, data: { displayConfig: JSON.stringify(config) } });
}

function checkColumnName(schema: NativeSchemaProperty[], name: string, exceptId?: string): string {
  const trimmed = name.trim().slice(0, 100);
  if (!trimmed) throw new NativeWriteError("Đặt tên cho cột.");
  if (schema.some((property) => property.id !== exceptId && property.name.toLowerCase() === trimmed.toLowerCase())) {
    throw new NativeWriteError(`Đã có cột tên “${trimmed}”.`);
  }
  return trimmed;
}

/** Adds a column to a native gallery, at the end. */
export async function addNativeColumn(galleryId: string, column: NewNativeColumn): Promise<string> {
  const schema = await loadSchema(galleryId);
  const name = checkColumnName(schema, column.name);
  if (!isCreatableNativeType(column.type)) throw new NativeWriteError("Kiểu cột không hợp lệ.");
  let id = newPropertyId();
  while (schema.some((property) => property.id === id)) id = newPropertyId();
  const sortOrder = Math.max(-1, ...(await db.nativeProperty.findMany({ where: { galleryId }, select: { sortOrder: true } })).map((row) => row.sortOrder)) + 1;
  const configOrder = await db.propertyConfig.aggregate({ where: { galleryId }, _max: { sortOrder: true } });
  await db.$transaction([
    db.nativeProperty.create({
      data: { galleryId, id, name, type: column.type, config: initialConfig(column.type) as Prisma.InputJsonValue, sortOrder },
    }),
    db.propertyConfig.create({
      data: {
        galleryId,
        notionPropertyId: id,
        notionPropertyName: name,
        notionPropertyType: column.type,
        sortOrder: (configOrder._max.sortOrder ?? -1) + 1,
      },
    }),
  ]);
  // Like Lark: a new key column numbers the records already there, oldest first.
  if (column.type === "key") await writeKeys(galleryId, id, parseKeyConfig(initialConfig("key")), null);
  await rebuildNativeSnapshot(galleryId);
  return id;
}

/** Renames a native gallery's column — the real name, not a Hallery-side label. */
export async function renameNativeColumn(galleryId: string, propertyId: string, name: string): Promise<void> {
  const schema = await loadSchema(galleryId);
  const renamed = schema.find((property) => property.id === propertyId);
  if (!renamed) throw new NativeWriteError("Cột này không còn tồn tại.");
  const trimmed = checkColumnName(schema, name, propertyId);
  // Typed formulas name columns as written; they follow the rename instead of breaking.
  const formulaUpdates = schema.flatMap((property) => {
    const doc = property.type === "formula" ? formulaOf(property.config) : null;
    if (!doc) return [];
    const next = renamePropInFormula(doc, renamed.name, trimmed);
    if (JSON.stringify(next) === JSON.stringify(doc)) return [];
    const names = new Map(schema.map((entry) => [entry.id, entry.id === propertyId ? trimmed : entry.name]));
    const expression = formulaToText(next, (id) => names.get(id) ?? "?").slice(0, 4000);
    return [
      db.nativeProperty.update({
        where: { galleryId_id: { galleryId, id: property.id } },
        data: { config: { expression, hallery: next } as unknown as Prisma.InputJsonValue },
      }),
    ];
  });
  await db.$transaction([
    db.nativeProperty.update({ where: { galleryId_id: { galleryId, id: propertyId } }, data: { name: trimmed } }),
    db.propertyConfig.updateMany({ where: { galleryId, notionPropertyId: propertyId }, data: { notionPropertyName: trimmed } }),
    ...formulaUpdates,
  ]);
  await rebuildNativeSnapshot(galleryId);
  await rebuildCategoryDependents(await identity(galleryId));
}

/**
 * Deletes a native gallery's column and every value it held. The title column stays: every
 * record needs one.
 */
export async function deleteNativeColumn(galleryId: string, propertyId: string): Promise<void> {
  const schema = await loadSchema(galleryId);
  const property = schema.find((entry) => entry.id === propertyId);
  if (!property) throw new NativeWriteError("Cột này không còn tồn tại.");
  if (property.type === "title") throw new NativeWriteError("Không xoá được cột tiêu đề — item nào cũng cần một tên.");
  await db.$transaction([
    db.nativeProperty.delete({ where: { galleryId_id: { galleryId, id: propertyId } } }),
    db.propertyConfig.deleteMany({ where: { galleryId, notionPropertyId: propertyId } }),
    db.categoryAxis.deleteMany({ where: { galleryId, notionPropertyId: propertyId } }),
    db.$executeRaw`UPDATE "NativeItem" SET properties = properties - ${propertyId} WHERE "galleryId" = ${galleryId}`,
  ]);
  await rebuildNativeSnapshot(galleryId);
  await rebuildCategoryDependents(await identity(galleryId));
}

/**
 * Gives a formula column its formula. Every record is worked out again: the snapshot is
 * rebuilt, since each one's value may change.
 */
export async function setNativeFormula(galleryId: string, propertyId: string, doc: FormulaDoc): Promise<void> {
  const schema = await loadSchema(galleryId);
  const property = schema.find((entry) => entry.id === propertyId);
  if (!property) throw new NativeWriteError("Cột này không còn tồn tại.");
  if (property.type !== "formula") throw new NativeWriteError("Cột này không phải cột công thức.");
  const problem = formulaProblem(doc);
  if (problem) throw new NativeWriteError(problem);
  const names = new Map(schema.map((entry) => [entry.id, entry.name]));
  const expression = formulaToText(doc, (id) => names.get(id) ?? "?").slice(0, 4000);
  await db.nativeProperty.update({
    where: { galleryId_id: { galleryId, id: propertyId } },
    data: { config: { expression, hallery: doc } as unknown as Prisma.InputJsonValue },
  });
  await rebuildNativeSnapshot(galleryId);
  await rebuildCategoryDependents(await identity(galleryId));
}

/* ---------- Key columns ---------- */

/**
 * Writes the keys of every live record of one key column, oldest first. With `previous`
 * (the config the keys were made with) each record keeps its number and only the text is
 * written again; without it, the records are numbered afresh from the start. Deleted
 * records lose theirs, so they hold back no numbers. One statement per 500 records, and no
 * record counts as edited.
 */
async function writeKeys(galleryId: string, propertyId: string, config: KeyConfig, previous: KeyConfig | null) {
  const items = await db.nativeItem.findMany({
    where: { galleryId, deletedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, properties: true, createdAt: true },
  });
  // Keeping numbers only works while the counting periods stay the same.
  const keep = previous !== null && previous.reset === config.reset;
  const fresh = numberInOrder(config, items.map((item) => item.createdAt));
  const keys = items.map((item, index) => {
    const old = keep ? parseKeyValue(valuesOf(item)[propertyId]?.key) : null;
    return { id: item.id, value: old ? makeKey(config, old.number, item.createdAt) : fresh[index] };
  });
  // A record that kept its number must not collide with one numbered now: fresh numbers
  // continue past the highest kept one in each period.
  if (keep) {
    const highest = new Map<string, number>();
    for (const [index, key] of keys.entries()) {
      if (parseKeyValue(valuesOf(items[index])[propertyId]?.key)) {
        highest.set(key.value.scope, Math.max(highest.get(key.value.scope) ?? -Infinity, key.value.number));
      }
    }
    for (const [index, key] of keys.entries()) {
      if (parseKeyValue(valuesOf(items[index])[propertyId]?.key)) continue;
      const next = Math.max(config.start, (highest.get(key.value.scope) ?? config.start - 1) + 1);
      highest.set(key.value.scope, next);
      keys[index] = { id: key.id, value: makeKey(config, next, items[index].createdAt) };
    }
  }

  for (let start = 0; start < keys.length; start += 500) {
    const rows = keys
      .slice(start, start + 500)
      .map((key) => Prisma.sql`(${key.id}, ${JSON.stringify({ type: "key", key: key.value })})`);
    await db.$executeRaw`
      UPDATE "NativeItem" AS n
      SET properties = jsonb_set(coalesce(n.properties, '{}'::jsonb), ARRAY[${propertyId}]::text[], v.value::jsonb)
      FROM (VALUES ${Prisma.join(rows)}) AS v(id, value)
      WHERE n."galleryId" = ${galleryId} AND n.id = v.id`;
  }
  await db.$executeRaw`
    UPDATE "NativeItem" SET properties = properties - ${propertyId}
    WHERE "galleryId" = ${galleryId} AND "deletedAt" IS NOT NULL`;
}

/**
 * Gives a key column its rule. Existing records keep their numbers and are written in the
 * new format — unless `renumber` is set, or the counter now restarts on a different period,
 * when they are numbered again from the start, oldest first.
 */
export async function setNativeKeyConfig(galleryId: string, propertyId: string, raw: unknown, renumber: boolean): Promise<void> {
  const schema = await loadSchema(galleryId);
  const property = schema.find((entry) => entry.id === propertyId);
  if (!property) throw new NativeWriteError("Cột này không còn tồn tại.");
  if (property.type !== "key") throw new NativeWriteError("Cột này không phải cột Key.");
  const config = parseKeyConfig(raw);
  await db.nativeProperty.update({
    where: { galleryId_id: { galleryId, id: propertyId } },
    data: { config: config as unknown as Prisma.InputJsonValue },
  });
  await writeKeys(galleryId, propertyId, config, renumber ? null : parseKeyConfig(property.config));
  await rebuildNativeSnapshot(galleryId);
  await rebuildCategoryDependents(await identity(galleryId));
}

/* ---------- Category columns ---------- */

/** The Category tables a gallery's columns may pick from: native ones in its workspace. */
export async function categoryTablesFor(galleryId: string) {
  const gallery = await db.gallery.findUniqueOrThrow({ where: { id: galleryId }, select: { workspaceId: true } });
  const galleries = await db.gallery.findMany({
    where: { workspaceId: gallery.workspaceId, source: "native", deletedAt: null },
    select: { id: true, name: true, icon: true, displayConfig: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const tables = galleries.filter(isCategoryTable);
  const columns = await db.nativeProperty.findMany({
    where: { galleryId: { in: tables.map((table) => table.id) } },
    orderBy: { sortOrder: "asc" },
    select: { galleryId: true, id: true, name: true, type: true },
  });
  return tables.map((table) => ({
    id: table.id,
    name: table.name,
    icon: table.icon,
    columns: columns.filter((column) => column.galleryId === table.id && column.type !== "title"),
  }));
}

/** Points a Category column at a Category table, and picks what its picker shows. */
export async function setNativeCategoryConfig(galleryId: string, propertyId: string, raw: unknown): Promise<void> {
  const schema = await loadSchema(galleryId);
  const property = schema.find((entry) => entry.id === propertyId);
  if (!property) throw new NativeWriteError("Cột này không còn tồn tại.");
  if (property.type !== "category") throw new NativeWriteError("Cột này không phải cột Category.");
  const config = parseCategoryRefConfig(raw);
  if (!config.gallery_id) throw new NativeWriteError("Chọn bảng Category cho cột này.");
  const tables = await categoryTablesFor(galleryId);
  const table = tables.find((entry) => entry.id === config.gallery_id);
  if (!table) throw new NativeWriteError("Bảng đó không phải bảng Category trong workspace này.");
  const known = new Set(table.columns.map((column) => column.id));
  config.show = config.show.filter((id) => known.has(id)).slice(0, MAX_CATEGORY_SHOWN);
  await db.nativeProperty.update({
    where: { galleryId_id: { galleryId, id: propertyId } },
    data: { config: config as unknown as Prisma.InputJsonValue },
  });
  await rebuildNativeSnapshot(galleryId);
}

/**
 * Every choice of each Category column of a gallery, as its picker lists them — in the order
 * the categories were added, with the fields the column shows. Free without Category columns.
 */
export async function categoryOptionsOf(galleryId: string): Promise<Record<string, CategoryEntry[]>> {
  const schema = (await loadSchema(galleryId)).filter((property) => property.type === "category");
  if (schema.length === 0) return {};
  const tables = await loadCategoryTables(categoryTargets(schema));
  const options: Record<string, CategoryEntry[]> = {};
  for (const property of schema) {
    const config = parseCategoryRefConfig(property.config);
    const table = tables.get(config.gallery_id);
    options[property.id] = table ? [...table.items.values()].map((item) => categoryEntry(table, item, config.show)) : [];
  }
  return options;
}

/** A native gallery's columns, for the structure editor. */
export async function nativeColumns(galleryId: string): Promise<NativeSchemaProperty[]> {
  return loadSchema(galleryId);
}

/**
 * A few of the newest records as formulas read them — Category picks with their names filled
 * in — for the formula editor to try a formula on while it is built.
 */
export async function formulaSamplesOf(galleryId: string, schema: NativeSchemaProperty[], take = 6) {
  const [rows, categories] = await Promise.all([
    db.nativeItem.findMany({
      where: { galleryId, deletedAt: null },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take,
      select: { id: true, properties: true, createdAt: true, updatedAt: true },
    }),
    categoryResolverFor(schema),
  ]);
  const titleId = schema.find((property) => property.type === "title")?.id;
  return rows.map((row) => {
    const values = { ...valuesOf(row) };
    for (const property of schema) {
      if (property.type !== "category") continue;
      values[property.id] = { type: "category", category: categories(property, storedCategoryIds(values[property.id])) };
    }
    return {
      id: row.id,
      title: titleId ? plainOf(values[titleId]?.title) : "",
      values,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}
