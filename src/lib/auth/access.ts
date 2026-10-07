import { db } from "@/lib/db";
import { getSession, requireAccount } from "@/lib/auth/session";

/**
 * Data ownership. Every gallery hangs off a Workspace (one Notion connection), and every
 * Workspace has an owner, so "may this account touch it" is one join away. Each page,
 * Server Action and route that takes an id from the browser checks it here, or folds
 * `galleryOf(owner)` / `workspaceOf(owner)` into the query it already makes — a gallery
 * that belongs to someone else then looks exactly like one that does not exist.
 */

/** The signed-in account's id; redirects to sign-in without one. */
export async function currentOwnerId(): Promise<string> {
  return (await requireAccount()).id;
}

/** For route handlers that answer data, not pages: the account id, or null to refuse. */
export async function apiOwnerId(): Promise<string | null> {
  const session = await getSession();
  if (!session || session.account.onboarding !== "complete" || session.account.mustChangePassword) return null;
  return session.account.id;
}

export const galleryOf =(ownerId: string) => ({ workspace: { ownerId } });
export const workspaceOf = (ownerId: string) => ({ ownerId });

export async function ownsGallery(ownerId: string, galleryId: string): Promise<boolean> {
  if (!galleryId) return false;
  const gallery = await db.gallery.findFirst({ where: { id: galleryId, ...galleryOf(ownerId) }, select: { id: true } });
  return Boolean(gallery);
}

export async function ownsWorkspace(ownerId: string, workspaceId: string): Promise<boolean> {
  if (!workspaceId) return false;
  const workspace = await db.workspace.findFirst({ where: { id: workspaceId, ownerId }, select: { id: true } });
  return Boolean(workspace);
}
