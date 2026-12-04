import { connection } from "next/server";
import { db } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { galleryOf } from "@/lib/auth/access";
import { GallerySidebar } from "@/components/gallery-sidebar";
import { AppChrome } from "@/components/app-chrome";
import { AccountButton } from "@/components/auth/account-button";
import { PasswordChangeScreen, UsernameClaimScreen } from "@/components/auth/onboarding-screens";

/**
 * Wraps the app in its frame: the sidebar on the tinted canvas, the page on a rounded sheet.
 *
 * A server component so the gallery list is fetched where the data is, rather than the
 * client asking for it on every navigation. The sidebar itself is interactive, so it stays
 * a client component below this one.
 *
 * Auto-added galleries appear here even though they are kept off the dashboard: the point
 * of the dashboard is a short list of what was chosen deliberately, while the sidebar is
 * where everything reachable belongs.
 *
 * Signed out, the page stands alone (the sign-in screen). An account that still owes a
 * step — a username after a Google sign-up, or a new password for the bootstrap
 * administrator — gets that step instead of the page, so nothing else is reachable.
 */
export async function AppShell({ children }: { children: React.ReactNode }) {
  // The gallery list lives in the database, which Next cannot see changing. Without this
  // the production build froze the dashboard and sidebar at whatever existed at build time.
  await connection();

  const session = await getSession().catch((error) => {
    console.error("Session check failed", error);
    return null;
  });
  if (!session) return <main className="flex min-h-dvh flex-1 flex-col">{children}</main>;

  const { account } = session;
  if (account.onboarding === "usernameRequired") return <UsernameClaimScreen account={account} />;
  if (account.mustChangePassword) return <PasswordChangeScreen account={account} />;

  // A failing sidebar query must not take every page down with it — the root layout sits
  // above every error boundary, so a throw here would leave only Next's bare error screen.
  const owned = galleryOf(account.id);
  const lists = await Promise.all([
    db.gallery.findMany({
      where: { deletedAt: null, ...owned },
      select: { id: true, name: true, icon: true, parentGalleryId: true, sortOrder: true, autoAdded: true, source: true },
    }),
    db.gallery.findMany({
      where: { deletedAt: { not: null }, ...owned },
      select: { id: true, name: true, source: true },
      orderBy: { deletedAt: "desc" },
    }),
    db.workspace.findMany({ where: { ownerId: account.id }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } }),
  ]).catch((error) => {
    console.error("Sidebar query failed", error);
    return null;
  });

  if (!lists || (lists[0].length === 0 && lists[1].length === 0)) {
    return (
      <>
        <div className="fixed top-3 right-3 z-30 rounded-full bg-surface/85 shadow-xs ring-1 ring-line backdrop-blur-md">
          <AccountButton account={account} compact />
        </div>
        <main className="flex min-h-dvh flex-1 flex-col">{children}</main>
        <AppChrome />
      </>
    );
  }

  const [galleries, trashed, workspaces] = lists;
  return (
    <div className="flex min-h-dvh flex-1 flex-col md:flex-row md:p-2 md:pl-0">
      <GallerySidebar galleries={galleries} trashed={trashed} workspaces={workspaces} account={account} />
      <main className="sheet flex flex-col">{children}</main>
      <AppChrome />
    </div>
  );
}
