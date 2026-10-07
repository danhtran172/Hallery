import type { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { apiOwnerId, galleryOf } from "@/lib/auth/access";
import { syncGalleryNotionSnapshot } from "@/lib/gallery-notion-cache";

/**
 * Asks the server to reconcile its own cache for one of the signed-in account's galleries.
 * Same-origin only, and it reveals no Notion data.
 */
function isTrustedSameOrigin(request: NextRequest) {
  return request.headers.get("origin") === request.nextUrl.origin;
}

export async function POST(request: NextRequest, ctx: RouteContext<"/api/galleries/[galleryId]/sync">) {
  if (!isTrustedSameOrigin(request)) return Response.json({ error: "Forbidden" }, { status: 403 });

  const { galleryId } = await ctx.params;
  const ownerId = await apiOwnerId();
  if (!ownerId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const gallery = await db.gallery.findFirst({
    where: { id: galleryId, ...galleryOf(ownerId) },
    include: { workspace: true },
  });
  if (!gallery) return Response.json({ error: "Not found" }, { status: 404 });

  try {
    const result = await syncGalleryNotionSnapshot({
      galleryId,
      dataSourceId: gallery.notionDataSourceId,
      accessToken: gallery.workspace.accessToken,
    });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    // The stale snapshot remains usable; callers only need to know to retry on their next
    // heartbeat, never why the Notion request failed.
    return Response.json({ error: "Sync unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
