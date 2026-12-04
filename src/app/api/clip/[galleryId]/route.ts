import type { NextRequest } from "next/server";
import { NotionAccessError } from "@/lib/notion-errors";
import {
  buildClipSchema,
  clipError,
  clipRequestProblem,
  clipSnapshot,
  findSavedPages,
  fullDataSource,
  loadClipGallery,
} from "@/lib/clip";

/**
 * One gallery as the clipper fills it: its writable fields, where pictures can go, and —
 * given `?url=` — the items that already hold that page, so a second save is a choice.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/clip/[galleryId]">) {
  const refused = clipRequestProblem(request);
  if (refused) return refused;
  const { galleryId } = await ctx.params;

  const { ownerId, gallery } = await loadClipGallery(galleryId);
  if (!ownerId) return clipError("Cần đăng nhập Hallery.", 401);
  if (!gallery) return clipError("Gallery không còn tồn tại.", 404);

  let snapshot;
  try {
    snapshot = await clipSnapshot(gallery);
  } catch (error) {
    if (error instanceof NotionAccessError) return clipError("Không đọc được database từ Notion.", 502);
    throw error;
  }
  const dataSource = fullDataSource(snapshot);
  if (!dataSource) return clipError("Không đọc được cấu trúc database.", 502);

  const pageUrl = request.nextUrl.searchParams.get("url");
  return Response.json({
    ...buildClipSchema(gallery, dataSource),
    saved: pageUrl ? findSavedPages(snapshot, dataSource, pageUrl) : [],
  });
}
