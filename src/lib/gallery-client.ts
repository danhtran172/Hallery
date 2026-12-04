import type { Client } from "@notionhq/client";
import { db } from "@/lib/db";
import { normalizeNotionId } from "@/lib/gallery-notion-cache";
import { getNotionClient } from "@/lib/notion";
import { nativeCreatePage, nativeDataSource, nativeDeletePage, nativeRetrievePage, nativeUpdatePage } from "@/lib/native-store";
import { NativeWriteError } from "@/lib/native-values";
import { nativeContentImageOf } from "@/lib/notion-cover";

/**
 * A Notion client for one workspace that also answers for its native galleries.
 *
 * Saving an item, adding one, running a button: each speaks to Notion's page API. A native
 * gallery's records are not in Notion, so the calls that name one of them — by page id, or
 * by the data source a new page goes into — are answered from Hallery's own tables here,
 * and everything else goes to Notion as before. The callers keep one way of writing.
 *
 * Covered: pages.retrieve / update / create, dataSources.retrieve, and the three block
 * calls the content-image picture uses. A native page's "body" is only that picture.
 */

/** Id of the stand-in image block a native page's body is made of. */
const NATIVE_IMAGE_BLOCK = "hallery-image:";

type Pages = Client["pages"];
type Blocks = Client["blocks"];

function imageUrlOf(media: unknown): string | null {
  const image = media as { external?: { url?: unknown } } | undefined;
  if (typeof image?.external?.url === "string") return image.external.url;
  if (media && typeof media === "object" && "file_upload" in media) {
    throw new NativeWriteError("Gallery lưu trên Hallery không nhận tệp tải lên Notion.");
  }
  return null;
}

function imageBlock(pageId: string, url: string) {
  return { object: "block", id: `${NATIVE_IMAGE_BLOCK}${pageId}`, type: "image", image: { type: "external", external: { url } } };
}

export function workspaceClient(workspace: { id: string; accessToken: string }): Client {
  const notion = getNotionClient(workspace.accessToken);

  let natives: Promise<{ id: string; notionDataSourceId: string }[]> | null = null;
  const nativeGalleries = () =>
    (natives ??= db.gallery.findMany({
      where: { workspaceId: workspace.id, source: "native" },
      select: { id: true, notionDataSourceId: true },
    }));

  /** The native gallery a page belongs to, or null for a Notion page. Deleted records count. */
  const pageHome = async (pageId: string): Promise<string | null> => {
    const galleries = await nativeGalleries();
    if (galleries.length === 0) return null;
    const item = await db.nativeItem.findFirst({
      where: { id: normalizeNotionId(pageId), galleryId: { in: galleries.map((gallery) => gallery.id) } },
      select: { galleryId: true },
    });
    return item?.galleryId ?? null;
  };
  const sourceHome = async (dataSourceId: string): Promise<string | null> => {
    const wanted = normalizeNotionId(dataSourceId);
    return (await nativeGalleries()).find((gallery) => normalizeNotionId(gallery.notionDataSourceId) === wanted)?.id ?? null;
  };
  const gone = () => new NativeWriteError("Item này không còn tồn tại.");

  const pages: Pages = {
    ...notion.pages,
    retrieve: (async (args: Parameters<Pages["retrieve"]>[0]) => {
      const home = await pageHome(args.page_id);
      if (!home) return notion.pages.retrieve(args);
      const page = await nativeRetrievePage(home, args.page_id);
      if (!page) throw gone();
      return page;
    }) as Pages["retrieve"],
    update: (async (args: Parameters<Pages["update"]>[0]) => {
      const home = await pageHome(args.page_id);
      if (!home) return notion.pages.update(args);
      const page = await nativeRetrievePage(home, args.page_id);
      if (!page) throw gone();
      if (args.in_trash || args.archived) {
        await nativeDeletePage(home, args.page_id);
        return page;
      }
      return nativeUpdatePage(home, args.page_id, {
        properties: args.properties as Record<string, unknown> | undefined,
        cover: args.cover,
        icon: args.icon,
      });
    }) as Pages["update"],
    create: (async (args: Parameters<Pages["create"]>[0]) => {
      const parent = args.parent as { data_source_id?: string };
      const home = parent.data_source_id ? await sourceHome(parent.data_source_id) : null;
      if (!home) return notion.pages.create(args);
      const children = ("children" in args ? args.children : undefined) as { type?: string; image?: unknown }[] | undefined;
      const picture = children?.find((block) => block.type === "image");
      return nativeCreatePage(home, {
        properties: args.properties as Record<string, unknown> | undefined,
        cover: args.cover,
        icon: args.icon,
        ...(picture ? { contentImage: imageUrlOf(picture.image) } : {}),
      });
    }) as Pages["create"],
  };

  const blocks: Blocks = {
    ...notion.blocks,
    update: (async (args: Parameters<Blocks["update"]>[0]) => {
      if (!args.block_id.startsWith(NATIVE_IMAGE_BLOCK)) return notion.blocks.update(args);
      const pageId = args.block_id.slice(NATIVE_IMAGE_BLOCK.length);
      const home = await pageHome(pageId);
      if (!home) throw gone();
      const url = imageUrlOf((args as { image?: unknown }).image);
      await nativeUpdatePage(home, pageId, { contentImage: url });
      return imageBlock(pageId, url ?? "");
    }) as Blocks["update"],
    children: {
      ...notion.blocks.children,
      list: (async (args: Parameters<Blocks["children"]["list"]>[0]) => {
        const home = await pageHome(args.block_id);
        if (!home) return notion.blocks.children.list(args);
        const page = await nativeRetrievePage(home, args.block_id);
        const url = page ? nativeContentImageOf(page) : null;
        return {
          object: "list",
          results: url ? [imageBlock(page!.id, url)] : [],
          next_cursor: null,
          has_more: false,
          type: "block",
          block: {},
        };
      }) as Blocks["children"]["list"],
      append: (async (args: Parameters<Blocks["children"]["append"]>[0]) => {
        const home = await pageHome(args.block_id);
        if (!home) return notion.blocks.children.append(args);
        const picture = (args.children as { type?: string; image?: unknown }[]).find((block) => block.type === "image");
        const url = picture ? imageUrlOf(picture.image) : null;
        if (url) await nativeUpdatePage(home, args.block_id, { contentImage: url });
        return { object: "list", results: url ? [imageBlock(args.block_id, url)] : [], next_cursor: null, has_more: false };
      }) as Blocks["children"]["append"],
    },
  };

  const dataSources: Client["dataSources"] = {
    ...notion.dataSources,
    retrieve: (async (args: Parameters<Client["dataSources"]["retrieve"]>[0]) => {
      const home = await sourceHome(args.data_source_id);
      return home ? nativeDataSource(home) : notion.dataSources.retrieve(args);
    }) as Client["dataSources"]["retrieve"],
  };

  // The real client underneath, with these three members answered here first.
  return Object.assign(Object.create(notion) as Client, { pages, blocks, dataSources });
}
