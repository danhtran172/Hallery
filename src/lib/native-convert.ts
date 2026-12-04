import { isFullDataSource, type PageObjectResponse } from "@notionhq/client";
import type { Prisma } from "@/generated/prisma/client";
import { readCoverImage } from "@/lib/cover-store";
import { db } from "@/lib/db";
import { crawlWholeGallery } from "@/lib/gallery-notion-cache";
import { parseViewLayoutConfig } from "@/lib/gallery-view";
import { isImportedNotionType } from "@/lib/native-button";
import { copyRemoteFile, storeNativeFile } from "@/lib/native-files";
import { rebuildNativeSnapshot } from "@/lib/native-store";
import { getNotionClient } from "@/lib/notion";
import { CONTENT_IMAGE, findFirstImageUrl, parseGalleryConfig } from "@/lib/notion-cover";
import { classifyNotionError, NOTION_PROBLEM_COPY } from "@/lib/notion-errors";

/*
 * Turning a Notion gallery into a native one: one complete crawl, then every record copied
 * into Hallery's tables with its Notion page id, so covers, cover positions, views and
 * layouts keyed by those ids keep working. Files Notion hosts are signed links that die
 * within the hour, so their bytes are copied into Hallery's storage (pictures shrunk to
 * Full HD); links to anywhere else stay links.
 *
 * Nothing is written to Notion. The database there is simply no longer read: from here on
 * the records are edited in Hallery only, and the two drift apart.
 */

/** File copies at once — each mostly waits on Notion's file host, then on Supabase. */
const COPY_CONCURRENCY = 6;
/** Notion allows about three requests a second; a body lookup per record is serial. */
const NOTION_GAP_MS = 340;

export type ConvertResult =
  | { error: null; items: number; files: number; lost: number }
  | { error: string };

type Value = PageObjectResponse["properties"][string];
type FileEntry = Extract<Value, { type: "files" }>["files"][number];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `work` over `items`, a few at a time, in order of the input. */
async function pool<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]);
      }
    }),
  );
  return results;
}

/** Whether a link points at Notion's own file hosting, which signs and expires it. */
function isNotionHosted(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return /(^|\.)(notion\.so|amazonaws\.com|notion-static\.com|notionusercontent\.com)$/i.test(host) && !url.includes("/images/page-cover/");
  } catch {
    return false;
  }
}

export async function convertGalleryToNative(galleryId: string, ownerId: string): Promise<ConvertResult> {
  const gallery = await db.gallery.findFirst({
    where: { id: galleryId, workspace: { ownerId } },
    include: { workspace: true, views: { select: { layoutConfig: true } } },
  });
  if (!gallery || gallery.deletedAt) return { error: "Gallery không còn tồn tại." };
  if (gallery.source === "native") return { error: "Gallery này đã lưu trên Hallery rồi." };

  // The latest of everything, with freshly signed file links to copy from.
  let snapshot;
  try {
    snapshot = await crawlWholeGallery({
      galleryId,
      dataSourceId: gallery.notionDataSourceId,
      accessToken: gallery.workspace.accessToken,
    });
  } catch (error) {
    const problem = NOTION_PROBLEM_COPY[classifyNotionError(error)];
    return { error: `Không đọc được database từ Notion: ${problem.title}. ${problem.body}` };
  }
  if (!isFullDataSource(snapshot.dataSourceRes)) return { error: "Notion không trả về cấu trúc của database này." };
  if (snapshot.queryRes.has_more) return { error: "Database quá lớn để chuyển một lần (hơn 40.000 item)." };
  const dataSource = snapshot.dataSourceRes;
  const pages = snapshot.pages;

  let files = 0;
  let lost = 0;
  const keep = async (url: string, name?: string): Promise<string | null> => {
    const copied = await copyRemoteFile(galleryId, url, name);
    if (copied) files += 1;
    else lost += 1;
    return copied?.url ?? null;
  };

  // Values, covers and icons, with every Notion-hosted file brought over.
  const converted = await pool(pages, COPY_CONCURRENCY, async (page) => {
    const values: Record<string, Record<string, unknown>> = {};
    for (const value of Object.values(page.properties)) {
      if (!isImportedNotionType(value.type)) continue;
      const { id, ...rest } = value as Value & Record<string, unknown>;
      if (value.type === "files") {
        const kept: FileEntry[] = [];
        for (const file of value.files) {
          const url = file.type === "file" ? file.file.url : file.external.url;
          if (file.type === "external" && !isNotionHosted(url)) {
            kept.push(file);
            continue;
          }
          const copied = await keep(url, file.name);
          if (copied) kept.push({ name: file.name, type: "external", external: { url: copied } });
        }
        values[id] = { ...rest, files: kept };
      } else {
        values[id] = rest;
      }
    }

    const mediaUrl = (media: PageObjectResponse["cover"] | PageObjectResponse["icon"]): string | null => {
      if (!media) return null;
      if (media.type === "file") return media.file.url;
      if (media.type === "external") return media.external.url;
      if (media.type === "custom_emoji") return media.custom_emoji.url;
      return null;
    };
    let cover: Prisma.InputJsonValue | null = null;
    const coverUrl = mediaUrl(page.cover);
    if (coverUrl) {
      const url = isNotionHosted(coverUrl) ? await keep(coverUrl, "cover") : coverUrl;
      if (url) cover = { type: "external", external: { url } };
    }
    let icon: Prisma.InputJsonValue | null = null;
    if (page.icon?.type === "emoji") icon = { type: "emoji", emoji: page.icon.emoji };
    else {
      const iconUrl = mediaUrl(page.icon);
      if (iconUrl) {
        const url = isNotionHosted(iconUrl) ? await keep(iconUrl, "icon") : iconUrl;
        if (url) icon = { type: "external", external: { url } };
      }
    }
    return { page, values, cover, icon };
  });

  // A gallery whose cards show the first picture in each page's body keeps that picture;
  // the rest of the body is not carried over (Hallery never showed it).
  const legacy = parseGalleryConfig(gallery.displayConfig);
  const usesContentImage = [legacy, ...gallery.views.map((view) => parseViewLayoutConfig(view.layoutConfig, legacy))].some(
    (config) => config.coverSource === CONTENT_IMAGE,
  );
  const contentImages = new Map<string, string>();
  if (usesContentImage) {
    const cached = await db.pageImageCache.findMany({
      where: { notionPageId: { in: pages.map((page) => page.id) }, storedFile: { not: null } },
      select: { notionPageId: true, storedFile: true },
    });
    const storedById = new Map(cached.map((row) => [row.notionPageId, row.storedFile!]));
    // Pictures Hallery already holds a copy of cost no Notion request at all.
    await pool([...storedById], COPY_CONCURRENCY, async ([pageId, storedFile]) => {
      const bytes = await readCoverImage(storedFile);
      if (!bytes) return;
      const extension = storedFile.split(".").pop() ?? "jpg";
      try {
        const stored = await storeNativeFile(galleryId, { bytes, contentType: `image/${extension === "jpg" ? "jpeg" : extension}` });
        contentImages.set(pageId, stored.url);
        files += 1;
      } catch {
        lost += 1;
      }
    });
    const notion = getNotionClient(gallery.workspace.accessToken);
    for (const page of pages) {
      if (contentImages.has(page.id)) continue;
      const url = await findFirstImageUrl(notion, page.id).catch(() => null);
      if (url) {
        const copied = await keep(url, "image");
        if (copied) contentImages.set(page.id, copied);
      }
      await wait(NOTION_GAP_MS);
    }
  }

  const schema = Object.entries(dataSource.properties).filter(([, property]) => isImportedNotionType(property.type));
  const CHUNK = 200;
  const itemRows = converted.map(({ page, values, cover, icon }) => ({
    galleryId,
    id: page.id,
    properties: values as Prisma.InputJsonValue,
    ...(cover ? { cover } : {}),
    ...(icon ? { icon } : {}),
    contentImage: contentImages.get(page.id) ?? null,
    createdAt: new Date(page.created_time),
    updatedAt: new Date(page.last_edited_time),
  }));

  await db.$transaction(
    [
      // A conversion that failed half-way before left nothing behind, but be sure.
      db.nativeItem.deleteMany({ where: { galleryId } }),
      db.nativeProperty.deleteMany({ where: { galleryId } }),
      db.nativeProperty.createMany({
        data: schema.map(([name, property], index) => ({
          galleryId,
          id: property.id,
          name,
          type: property.type,
          config: ((property as unknown as Record<string, unknown>)[property.type] ?? {}) as Prisma.InputJsonValue,
          sortOrder: index,
        })),
      }),
      ...Array.from({ length: Math.ceil(itemRows.length / CHUNK) }, (_, index) =>
        db.nativeItem.createMany({ data: itemRows.slice(index * CHUNK, (index + 1) * CHUNK) }),
      ),
      db.gallery.update({ where: { id: galleryId }, data: { source: "native", convertedAt: new Date() } }),
    ],
    { timeout: 60_000 },
  );
  await rebuildNativeSnapshot(galleryId);
  return { error: null, items: pages.length, files, lost };
}
