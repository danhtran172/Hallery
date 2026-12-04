"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createGalleryView,
  deleteGalleryView,
  duplicateGalleryView,
  moveGalleryView,
  renameGalleryView,
} from "@/app/galleries/[galleryId]/view-actions";
import { CreateDatabaseDialog } from "@/components/create-database-dialog";
import { GalleryGlyph } from "@/components/gallery-glyph";
import { Icon, type IconName } from "@/components/icons";
import { LinkDatabaseDialog } from "@/components/link-database-dialog";
import { toast } from "@/components/toaster";
import { confirmDialog } from "@/components/confirm-dialog";
import { useDismiss } from "@/lib/use-dismiss";
import type { ViewType } from "@/lib/table-layout";

export type GalleryViewTab = { id: string; name: string; type: ViewType };

/** Another gallery in the same group — its parent, a sibling or a child — shown as a tab. */
export type LinkedGalleryTab = { id: string; name: string; icon: string | null };

/**
 * Tabs and the deliberately small set of actions that change the saved view itself. The
 * open view's tab doubles as that view's menu, so the bar holds the tabs and one "+".
 *
 * Galleries nested together read as one set of tabs: the ones placed before this gallery
 * (its parent, earlier siblings) sit left of its views, the rest to the right. Those tabs
 * open their own gallery; only this gallery's views switch in place.
 */
export function GalleryViewBar({
  workspaceId,
  galleryId,
  galleryName,
  views,
  activeViewId,
  linkedBefore = [],
  linkedAfter = [],
  notion = true,
}: {
  /** False in a workspace started without Notion: no Notion database to link or create. */
  notion?: boolean;
  workspaceId: string;
  galleryId: string;
  galleryName: string;
  views: GalleryViewTab[];
  activeViewId: string;
  linkedBefore?: LinkedGalleryTab[];
  linkedAfter?: LinkedGalleryTab[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  // The open view's menu hangs under its own tab: where, measured against the bar, since the
  // tab strip scrolls sideways and would clip a menu placed inside it.
  const [menuAt, setMenuAt] = useState<number | null>(null);
  const menuOpen = menuAt !== null;
  const closeMenu = () => setMenuAt(null);
  const [addOpen, setAddOpen] = useState(false);
  const [dialog, setDialog] = useState<"link" | "create" | null>(null);
  const [renaming, setRenaming] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLDivElement>(null);
  // The whole bar counts as inside: a press on the tab itself must toggle the menu, not
  // close it and open it again.
  useDismiss(barRef, menuOpen, closeMenu);
  useDismiss(addRef, addOpen, () => setAddOpen(false));

  function toggleMenu(tab: HTMLElement) {
    if (menuOpen) return setMenuAt(null);
    const bar = barRef.current?.getBoundingClientRect();
    const left = tab.getBoundingClientRect().left - (bar?.left ?? 0);
    // Kept on screen when the tab sits at the bar's right end.
    setMenuAt(Math.max(0, Math.min(left, (bar?.width ?? 0) - 208)));
  }

  function go(viewId: string) {
    setMenuAt(null);
    const next = new URLSearchParams(params.toString());
    next.set("view", viewId);
    next.delete("cardPage");
    router.push(`${pathname}?${next}`, { scroll: false });
  }

  function run(change: () => Promise<{ error: string | null; viewId?: string }>) {
    closeMenu();
    setAddOpen(false);
    startTransition(async () => {
      try {
        const result = await change();
        if (result.error) toast(result.error, "error");
        else if (result.viewId) go(result.viewId);
        else router.refresh();
      } catch {
        toast("Không lưu được view. Thử lại sau giây lát.", "error");
      }
    });
  }

  const index = views.findIndex((view) => view.id === activeViewId);
  const current = views[index];

  function rename(name: string) {
    setRenaming(false);
    if (!name.trim() || name.trim() === current?.name) return;
    run(() => renameGalleryView(galleryId, activeViewId, name));
  }

  async function remove() {
    closeMenu();
    const sure = await confirmDialog({
      title: `Xoá view “${current?.name ?? ""}”?`,
      body: "Bộ lọc, sắp xếp và bố cục card riêng của view này sẽ mất.",
      confirm: "Xoá view",
      danger: true,
    });
    if (sure) run(() => deleteGalleryView(galleryId, activeViewId));
  }

  const items: { label: string; icon: IconName; run: () => void; disabled?: boolean; danger?: boolean }[] = [
    {
      label: "Đổi tên",
      icon: "pencil",
      run: () => {
        closeMenu();
        setRenaming(true);
      },
    },
    { label: "Nhân bản", icon: "copy", run: () => run(() => duplicateGalleryView(galleryId, activeViewId)) },
    {
      label: "Dời sang trái",
      icon: "chevron-left",
      run: () => run(() => moveGalleryView(galleryId, activeViewId, -1)),
      disabled: index <= 0,
    },
    {
      label: "Dời sang phải",
      icon: "chevron-right",
      run: () => run(() => moveGalleryView(galleryId, activeViewId, 1)),
      disabled: index === views.length - 1,
    },
    { label: "Xoá view", icon: "trash", run: remove, disabled: views.length <= 1, danger: true },
  ];

  const addItems: { label: string; hint: string; icon: IconName; run: () => void }[] = [
    {
      label: "Dạng xem mới",
      hint: "Lọc, sắp xếp, bố cục khác trên database này",
      icon: "layers",
      run: () => run(() => createGalleryView(galleryId, activeViewId)),
    },
    ...(notion
      ? [
          {
            label: "Từ database khác…",
            hint: "Một database đã có trong Notion, thành tab bên cạnh",
            icon: "link" as const,
            run: () => {
              setAddOpen(false);
              setDialog("link");
            },
          },
        ]
      : []),
    {
      label: "Database mới…",
      hint: notion ? "Tạo database (trên Hallery hoặc Notion) rồi thêm làm tab" : "Tạo database mới rồi thêm làm tab",
      icon: "database",
      run: () => {
        setAddOpen(false);
        setDialog("create");
      },
    },
  ];

  function linkedTab(tab: LinkedGalleryTab) {
    return (
      <Link key={tab.id} href={`/galleries/${tab.id}`} role="tab" aria-selected={false} title={`Mở gallery “${tab.name}”`}>
        <GalleryGlyph name={tab.name} icon={tab.icon} size="xs" />
        {tab.name}
      </Link>
    );
  }

  return (
    <div ref={barRef} className={`relative flex min-w-0 items-center gap-1 transition-opacity ${pending ? "opacity-70" : ""}`}>
      {dialog === "link" && (
        <LinkDatabaseDialog
          gallery={{ id: galleryId, name: galleryName }}
          onClose={() => setDialog(null)}
          onCreateNew={() => setDialog("create")}
        />
      )}
      {dialog === "create" && (
        <CreateDatabaseDialog
          workspaceId={workspaceId}
          parentGallery={{ id: galleryId, name: galleryName }}
          notion={notion}
          onClose={() => setDialog(null)}
        />
      )}
      <div role="tablist" aria-label="View" className="segmented">
        {linkedBefore.map(linkedTab)}
        {views.map((view) =>
          renaming && view.id === activeViewId ? (
            <input
              key={view.id}
              autoFocus
              defaultValue={view.name}
              aria-label="Tên view"
              onBlur={(event) => rename(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") rename(event.currentTarget.value);
                if (event.key === "Escape") setRenaming(false);
              }}
              className="w-32 bg-surface text-ink shadow-xs outline-none"
            />
          ) : (
            <button
              key={view.id}
              type="button"
              role="tab"
              aria-selected={view.id === activeViewId}
              // The open view's tab is also its menu: rename, duplicate, move, delete. One
              // press less to find, and one button less in the bar, than a separate "⋯".
              {...(view.id === activeViewId ? { "aria-haspopup": "menu" as const, "aria-expanded": menuOpen } : {})}
              disabled={pending && view.id === activeViewId}
              onClick={(event) => (view.id === activeViewId ? toggleMenu(event.currentTarget) : go(view.id))}
              title={view.id === activeViewId ? "Đổi tên, nhân bản, dời, xoá view này" : undefined}
            >
              {view.type === "table" && <Icon name="table" className="size-3.5" label="Bảng" />}
              {view.name}
              {view.id === activeViewId && (
                <Icon
                  name="chevron-down"
                  className={`-mr-1 size-3 text-faint transition-transform duration-150 ${menuOpen ? "rotate-180" : ""}`}
                />
              )}
            </button>
          ),
        )}
        {linkedAfter.map(linkedTab)}
      </div>

      {menuOpen && (
        <div
          role="menu"
          aria-label={`Tuỳ chọn view ${current?.name ?? ""}`}
          className="popover absolute top-full z-30 mt-1.5 w-52 p-1.5"
          style={{ left: menuAt ?? 0 }}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={item.run}
              className={`menu-item ${item.danger ? "text-danger hover:text-danger [&_svg]:text-danger" : ""}`}
            >
              <Icon name={item.icon} />
              {item.label}
            </button>
          ))}
        </div>
      )}

      <div ref={addRef} className="relative">
        <button
          type="button"
          disabled={pending}
          aria-haspopup="menu"
          aria-expanded={addOpen}
          aria-label="Tạo view mới"
          title="Tạo view mới"
          onClick={() => {
            closeMenu();
            setAddOpen((open) => !open);
          }}
          className="btn btn-ghost btn-sm btn-icon text-muted"
        >
          <Icon name="plus" />
        </button>
        {addOpen && (
          <div role="menu" className="popover absolute top-full left-0 z-30 mt-1 w-72 p-1.5">
            {addItems.map((item) => (
              <button key={item.label} type="button" role="menuitem" onClick={item.run} className="menu-item items-start">
                <Icon name={item.icon} />
                <span className="min-w-0">
                  <span className="block text-ink">{item.label}</span>
                  <span className="block text-xs text-muted">{item.hint}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

    </div>
  );
}
