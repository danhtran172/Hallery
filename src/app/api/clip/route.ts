import { db } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { galleryOf } from "@/lib/auth/access";
import { clipRequestProblem } from "@/lib/clip";

/**
 * The web clipper's first call: who is signed in, and which galleries a page can go into.
 * A 401 here is how the extension learns it has to send the reader to sign in.
 */
export async function GET(request: Request) {
  const refused = clipRequestProblem(request);
  if (refused) return refused;

  const session = await getSession();
  if (!session) return Response.json({ error: "Cần đăng nhập Hallery." }, { status: 401 });
  const account = session.account;
  if (account.onboarding !== "complete" || account.mustChangePassword) {
    return Response.json({ error: "Tài khoản chưa xong bước thiết lập — mở Hallery để hoàn tất." }, { status: 403 });
  }

  const galleries = await db.gallery.findMany({
    where: { deletedAt: null, ...galleryOf(account.id) },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      icon: true,
      source: true,
      autoAdded: true,
      parentGalleryId: true,
      workspace: { select: { id: true, name: true } },
    },
  });

  return Response.json({
    account: { username: account.username, email: account.email },
    galleries: galleries.map((gallery) => ({
      id: gallery.id,
      name: gallery.name,
      icon: gallery.icon,
      source: gallery.source,
      hidden: gallery.autoAdded,
      parentId: gallery.parentGalleryId,
      workspace: gallery.workspace.name,
      workspaceId: gallery.workspace.id,
    })),
  });
}
