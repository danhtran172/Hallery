import { isFullDataSource, type DataSourceObjectResponse, type PageObjectResponse } from "@notionhq/client";
import { db } from "@/lib/db";
import { apiOwnerId, galleryOf } from "@/lib/auth/access";
import { TITLE_FIELD_ID } from "@/lib/card-layout";
import { parseImageSets, MAX_SET_IMAGES } from "@/lib/card-preview";
import { FORM_FIELD_TYPES, parseFormDefaults, parseFormLastValues, type DefaultMode } from "@/lib/create-form";
import { parseDisplayConfig } from "@/lib/display-config";
import { SNAPSHOT_META_SELECT, getGalleryNotionSnapshot, type GalleryNotionSnapshot } from "@/lib/gallery-notion-cache";
import { parseViewLayoutConfig } from "@/lib/gallery-view";
import { CONTENT_IMAGE, PAGE_COVER, PROPERTY_PREFIX, parseGalleryConfig, type GalleryConfig } from "@/lib/notion-cover";
import { getPageTitle, getTitlePropertyName } from "@/lib/notion-schema";
import { optionColorsOf } from "@/lib/pill-colors";

/*
 * The web clipper ("Lưu vào Hallery", the browser extension in /extension): it reads a page
 * someone is looking at and adds it to a gallery as one new item, the way the "+ Thêm item"
 * form does. Everything here is that form's rules again, spoken as JSON to an extension
 * instead of FormData to a Server Action — values only, the database's schema untouched.
 *
 * The extension is signed in by the same session cookies as the app (it has host access to
 * Hallery, so the browser sends them). What keeps another website from riding on those
 * cookies is the custom header below: a page cannot send it cross-site without a CORS
 * preflight, and these routes never answer one.
 */

export const CLIP_HEADER = "x-hallery-clip";

/** Property types the clipper writes: the form's, plus Files, which it fills with pictures. */
const CLIP_VALUE_TYPES = FORM_FIELD_TYPES;
const CLIP_FILE_LIMIT = 20;

export type ClipField = {
  /** Notion property id — what values are keyed by on the way back. */
  id: string;
  name: string;
  label: string;
  type: string;
  options?: string[];
  optionColors?: Record<string, string>;
  required: boolean;
  /** What the gallery's own form would start the field on. "today" is resolved by the caller. */
  defaultMode: DefaultMode;
  defaultValue: string;
};

export type ClipImageTarget = {
  /** "cover" | "content" | "prop:<property id>" | "set:<image set id>" */
  key: string;
  label: string;
  kind: "cover" | "content" | "files" | "url" | "set";
  max: number;
};

export type ClipSchema = {
  gallery: { id: string; name: string; icon: string | null; source: string; workspace: string };
  fields: ClipField[];
  imageTargets: ClipImageTarget[];
  /** Where the page's main picture goes unless the reader moves it. */
  defaultImageTarget: string | null;
};

/** The refusal for anything not sent by the extension, or null when the request may go on. */
export function clipRequestProblem(request: Request): Response | null {
  if (request.headers.get(CLIP_HEADER) !== "1") {
    return Response.json({ error: "Chỉ tiện ích Hallery mới gọi được địa chỉ này." }, { status: 403 });
  }
  return null;
}

export function clipError(message: string, status = 400): Response {
  return Response.json({ error: message }, { status });
}

/** The gallery as the clipper needs it, when the signed-in account owns it. */
export async function loadClipGallery(galleryId: string) {
  const ownerId = await apiOwnerId();
  if (!ownerId) return { ownerId: null, gallery: null } as const;
  const gallery = await db.gallery.findFirst({
    where: { id: galleryId, deletedAt: null, ...galleryOf(ownerId) },
    include: {
      workspace: true,
      propertyConfigs: { orderBy: { sortOrder: "asc" } },
      views: { orderBy: { sortOrder: "asc" }, take: 1, select: { id: true, layoutConfig: true } },
      notionCache: { select: SNAPSHOT_META_SELECT },
    },
  });
  return { ownerId, gallery } as const;
}

export type ClipGallery = NonNullable<Awaited<ReturnType<typeof loadClipGallery>>["gallery"]>;

export async function clipSnapshot(gallery: ClipGallery): Promise<GalleryNotionSnapshot> {
  return getGalleryNotionSnapshot({
    galleryId: gallery.id,
    dataSourceId: gallery.notionDataSourceId,
    accessToken: gallery.workspace.accessToken,
    meta: gallery.notionCache,
  });
}

export function fullDataSource(snapshot: GalleryNotionSnapshot): DataSourceObjectResponse | null {
  return isFullDataSource(snapshot.dataSourceRes) ? snapshot.dataSourceRes : null;
}

function optionsOf(schema: { type: string; [key: string]: unknown } | undefined): string[] | undefined {
  if (schema?.type === "select" || schema?.type === "status" || schema?.type === "multi_select") {
    return (schema[schema.type] as { options: { name: string }[] }).options.map((option) => option.name);
  }
  return undefined;
}

/** The gallery's cover source as the first view reads it, falling back to the gallery's own. */
function coverSourceOf(gallery: ClipGallery, config: GalleryConfig): string {
  const view = gallery.views[0];
  return (view ? parseViewLayoutConfig(view.layoutConfig, config) : config).coverSource ?? PAGE_COVER;
}

/**
 * What the clipper may fill in this gallery: every property Hallery manages and can write,
 * in Hallery's order and under Hallery's names, and every place a picture can go.
 */
export function buildClipSchema(gallery: ClipGallery, dataSource: DataSourceObjectResponse): ClipSchema {
  const config = parseGalleryConfig(gallery.displayConfig);
  const defaults = parseFormDefaults(config.formDefaults);
  const lastValues = parseFormLastValues(config.formLastValues);
  const titleName = getTitlePropertyName(dataSource.properties);
  const schemaByName = dataSource.properties;
  const managed = new Map(
    gallery.propertyConfigs.filter((p) => !p.disabled && !p.isMissing).map((p) => [p.notionPropertyId, p]),
  );

  const fields: ClipField[] = [];
  const imageTargets: ClipImageTarget[] = [];
  const nameToId = new Map<string, string>();

  const entries = Object.entries(schemaByName).sort(([, a], [, b]) => {
    const order = (id: string) => managed.get(id)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
    return order(a.id) - order(b.id);
  });
  for (const [name, schema] of entries) {
    nameToId.set(name, schema.id);
    const isTitle = name === titleName;
    const managedConfig = managed.get(schema.id);
    // A property Hallery stopped managing stays out, as everywhere else. The title always counts.
    if (!isTitle && !managedConfig) continue;
    const label = isTitle
      ? name
      : parseDisplayConfig(managedConfig!.displayConfig).nameOverride?.trim() || name;

    if (schema.type === "files") {
      imageTargets.push({ key: `prop:${schema.id}`, label, kind: "files", max: CLIP_FILE_LIMIT });
      continue;
    }
    if (!CLIP_VALUE_TYPES.has(schema.type)) continue;

    // The form keys the title by its own pseudo-id; its settings are found under either.
    const formKey = isTitle ? TITLE_FIELD_ID : schema.id;
    const fieldDefaults = defaults[formKey] ?? defaults[schema.id];
    const mode = fieldDefaults?.defaultMode ?? "none";
    fields.push({
      id: schema.id,
      name,
      label,
      type: isTitle ? "title" : schema.type,
      options: optionsOf(schema),
      optionColors: optionColorsOf(schema),
      required: fieldDefaults?.required === true,
      defaultMode: mode,
      defaultValue:
        mode === "static" ? (fieldDefaults?.defaultValue ?? "") : mode === "last" ? (lastValues[formKey] ?? "") : "",
    });
  }
  // The title leads, whatever Hallery's order says — it is the one field every item has.
  fields.sort((a, b) => Number(b.type === "title") - Number(a.type === "title"));

  imageTargets.unshift({ key: "cover", label: "Ảnh bìa (page cover)", kind: "cover", max: 1 });

  const coverSource = coverSourceOf(gallery, config);
  const formTarget = config.formCoverTarget;
  const named = [coverSource, formTarget].filter((value): value is string => Boolean(value));
  if (named.includes(CONTENT_IMAGE)) {
    imageTargets.push({ key: "content", label: "Ảnh đầu nội dung page", kind: "content", max: 1 });
  }
  // A URL property only holds a picture when the gallery reads its cover from it.
  for (const target of named) {
    if (!target.startsWith(PROPERTY_PREFIX)) continue;
    const name = target.slice(PROPERTY_PREFIX.length);
    const schema = schemaByName[name];
    if (schema?.type !== "url" || imageTargets.some((t) => t.key === `prop:${schema.id}`)) continue;
    imageTargets.push({ key: `prop:${schema.id}`, label: `${name} (link ảnh)`, kind: "url", max: 1 });
  }
  for (const set of parseImageSets(config.imageSets)) {
    imageTargets.push({ key: `set:${set.id}`, label: set.name, kind: "set", max: MAX_SET_IMAGES });
  }

  const keyOf = (target: string): string | null => {
    if (target === PAGE_COVER) return "cover";
    if (target === CONTENT_IMAGE) return "content";
    if (target.startsWith(PROPERTY_PREFIX)) {
      const id = nameToId.get(target.slice(PROPERTY_PREFIX.length));
      return id ? `prop:${id}` : null;
    }
    return null;
  };
  const preferred = keyOf(formTarget ?? coverSource);
  const defaultImageTarget =
    preferred && imageTargets.some((t) => t.key === preferred) ? preferred : (imageTargets[0]?.key ?? null);

  return {
    gallery: {
      id: gallery.id,
      name: gallery.name,
      icon: gallery.icon,
      source: gallery.source,
      workspace: gallery.workspace.name,
    },
    fields,
    imageTargets,
    defaultImageTarget,
  };
}

/**
 * A page address reduced to what identifies the page: no fragment, no tracking parameters,
 * no trailing slash, no "www." — so the same article shared two ways still matches.
 */
export function normalizePageUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|igshid$|mc_|ref$|ref_src$|si$|spm$)/i.test(key)) url.searchParams.delete(key);
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "");
  const query = url.searchParams.toString();
  return `${host}${path}${query ? `?${query}` : ""}`;
}

/** Items of the gallery that already hold this page's address in a URL property. */
export function findSavedPages(
  snapshot: GalleryNotionSnapshot,
  dataSource: DataSourceObjectResponse,
  pageUrl: string,
): { pageId: string; title: string }[] {
  const wanted = normalizePageUrl(pageUrl);
  if (!wanted) return [];
  const titleName = getTitlePropertyName(dataSource.properties);
  const urlNames = Object.entries(dataSource.properties)
    .filter(([, schema]) => schema.type === "url")
    .map(([name]) => name);
  if (urlNames.length === 0) return [];

  const matches: { pageId: string; title: string }[] = [];
  for (const page of snapshot.pages) {
    if (page.in_trash || page.archived) continue;
    const hit = urlNames.some((name) => {
      const value = (page.properties[name] as Extract<PageObjectResponse["properties"][string], { type: "url" }> | undefined)?.url;
      return value ? normalizePageUrl(value) === wanted : false;
    });
    if (hit) matches.push({ pageId: page.id, title: getPageTitle(page, titleName) });
    if (matches.length >= 3) break;
  }
  return matches;
}
