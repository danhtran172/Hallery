import type { NextRequest } from "next/server";
import { resolveContentImage } from "@/lib/content-image-cache";
import { db } from "@/lib/db";
import { apiOwnerId, galleryOf } from "@/lib/auth/access";
import { nativeRetrievePage } from "@/lib/native-store";
import { nativeContentImageOf } from "@/lib/notion-cover";

/**
 * Resolves the first image inside a Notion page, one page per request so the Gallery can
 * fill covers in lazily instead of blocking on a crawl of every page.
 *
 * The answer is a Hallery URL wherever possible: the bytes get downloaded on first
 * resolve, after which the cover survives Notion's one-hour signed URLs and needs no
 * further requests. Notion's own URL is only returned when storing the copy failed.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/galleries/[galleryId]/content-image">) {
  const { galleryId } = await ctx.params;
  const pageId = request.nextUrl.searchParams.get("pageId");
  if (!pageId) return Response.json({ error: "pageId là bắt buộc" }, { status: 400 });

  const ownerId = await apiOwnerId();
  if (!ownerId) return Response.json({ error: "Cần đăng nhập" }, { status: 401 });
  const gallery = await db.gallery.findFirst({ where: { id: galleryId, ...galleryOf(ownerId) }, include: { workspace: true } });
  if (!gallery) return Response.json({ error: "Gallery không tồn tại" }, { status: 404 });

  // A native record has no body to search, only the picture it keeps in its place.
  if (gallery.source === "native") {
    const page = await nativeRetrievePage(galleryId, pageId);
    return Response.json({ url: page ? (nativeContentImageOf(page) ?? null) : null });
  }
  const resolved = await resolveContentImage(gallery.workspace.accessToken, pageId);
  return Response.json({ url: resolved.fullUrl });
}
