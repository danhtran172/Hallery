"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { Icon } from "@/components/icons";
import { confirmLeave } from "@/lib/unsaved-guard";

/**
 * The cards behind the popup, in the order the Gallery shows them. Read from the page rather
 * than sent along: the grid is still mounted under the popup, so its links already are the
 * ordered list — no payload, and it always matches what the reader just saw.
 */
function cardHrefs(): string[] {
  return [...document.querySelectorAll<HTMLAnchorElement>("a.g-card-link")].map((anchor) => anchor.getAttribute("href") ?? "");
}

const pathOf = (href: string) => href.split("?")[0];

/** How long the popup takes to leave (`animate-sink-out`), before history goes back. */
const LEAVE_MS = 120;

const noSubscription = () => () => {};

/** Previous and next card around the open item, as one comparable string. */
function neighbourSnapshot(pathname: string): string {
  const hrefs = cardHrefs();
  const index = hrefs.findIndex((href) => pathOf(href) === pathname);
  return JSON.stringify({
    prev: index > 0 ? hrefs[index - 1] : null,
    next: index >= 0 && index < hrefs.length - 1 ? hrefs[index + 1] : null,
    index,
    total: hrefs.length,
  });
}

type Neighbours = { prev: string | null; next: string | null; index: number; total: number };

/**
 * Where the item's own actions (Sửa, Mở trong Notion) go: the popup's top bar, beside its
 * close button. `null` outside the popup, where the item keeps them above its body; inside,
 * `slot` is null only until the bar mounts.
 */
const DetailActionsSlot = createContext<{ slot: HTMLElement | null } | null>(null);

export const useDetailActionsSlot = () => useContext(DetailActionsSlot);

function parseNeighbours(snapshot: string): Neighbours {
  return snapshot ? (JSON.parse(snapshot) as Neighbours) : { prev: null, next: null, index: -1, total: 0 };
}

/**
 * The Card Detail as a popup over the Gallery. Closing goes back in history, which returns
 * to the Gallery exactly as it was — scroll, filters and all — since it never left. ‹ › and
 * the arrow keys step through the cards behind it, replacing rather than pushing, so Back
 * still means "close".
 */
export function ItemDetailModal({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const dialogRef = useRef<HTMLElement>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  // The grid behind is the store; re-read on every render, which each step causes anyway.
  // The snapshot is a string so an unchanged grid compares equal.
  const snapshot = useSyncExternalStore(
    noSubscription,
    () => neighbourSnapshot(pathname),
    () => "",
  );
  const neighbours = parseNeighbours(snapshot);

  // Closing plays the popup's exit before history steps back; `leaving` holds that moment.
  const [leaving, setLeaving] = useState(false);
  const close = useCallback(async () => {
    if (!(await confirmLeave())) return;
    setLeaving(true);
    window.setTimeout(() => router.back(), LEAVE_MS);
    // Going back unmounts the popup. Should it ever not, it must not stay faded out.
    window.setTimeout(() => setLeaving(false), 800);
  }, [router]);

  const go = useCallback(
    async (href: string | null) => {
      if (!href || !(await confirmLeave())) return;
      router.replace(href, { scroll: false });
    },
    [router],
  );

  // Each item starts at its top.
  useEffect(() => {
    dialogRef.current?.scrollTo({ top: 0 });
  }, [pathname]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Inside a field, Escape and the arrows belong to the field.
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable=true]")) return;
      // A dialog opened from the item (a button's form, a confirmation) owns the keyboard.
      if (document.querySelectorAll("[aria-modal=true]").length > 1) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape") void close();
      else if (event.key === "ArrowLeft") void go(neighbours.prev);
      else if (event.key === "ArrowRight") void go(neighbours.next);
      // E opens the item for editing, the way N adds one from the grid.
      else if (event.key.toLowerCase() === "e") {
        const edit = dialogRef.current?.querySelector<HTMLButtonElement>("[data-item-edit]");
        if (edit) {
          event.preventDefault();
          edit.click();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [close, go, neighbours]);

  useEffect(() => {
    // The page behind stays put while the popup scrolls on its own.
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    const previousFocus = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = overflow;
      previousFocus?.focus?.({ preventScroll: true });
    };
  }, []);

  return (
    <div
      className={`fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-scrim p-2 backdrop-blur-sm sm:items-center sm:p-8 ${
        leaving ? "animate-fade-out" : "animate-fade-in"
      }`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) void close();
      }}
      role="presentation"
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        aria-label="Chi tiết item"
        aria-modal="true"
        className={`relative my-auto max-h-full w-full max-w-5xl overflow-y-auto rounded-[1.75rem] bg-surface shadow-pop ring-1 ring-line outline-none sm:max-h-[calc(100dvh-4rem)] ${
          leaving ? "animate-sink-out" : "animate-rise-in"
        }`}
        role="dialog"
      >
        <div className="sticky top-0 z-20 flex items-center justify-end gap-1 bg-surface/90 px-3 py-3 backdrop-blur-md sm:px-4">
          {neighbours.total > 1 && neighbours.index >= 0 && (
            <div className="mr-auto flex items-center gap-1 pl-1">
              <button
                type="button"
                onClick={() => go(neighbours.prev)}
                disabled={!neighbours.prev}
                aria-label="Item trước"
                title="Item trước (←)"
                className="btn btn-ghost btn-sm btn-icon"
              >
                <Icon name="chevron-left" />
              </button>
              <span className="min-w-14 text-center text-xs text-faint tabular-nums">
                {neighbours.index + 1} / {neighbours.total}
              </span>
              <button
                type="button"
                onClick={() => go(neighbours.next)}
                disabled={!neighbours.next}
                aria-label="Item sau"
                title="Item sau (→)"
                className="btn btn-ghost btn-sm btn-icon"
              >
                <Icon name="chevron-right" />
              </button>
            </div>
          )}
          <div ref={setActionsSlot} className="flex min-w-0 items-center gap-1" />
          <button
            aria-label="Đóng"
            title="Đóng (Esc)"
            className="btn btn-secondary btn-sm btn-icon ml-2"
            onClick={close}
            type="button"
          >
            <Icon name="x" />
          </button>
        </div>
        <DetailActionsSlot.Provider value={{ slot: actionsSlot }}>
          {/* Keyed by the item: stepping with ‹ › swaps the body in rather than snapping it. */}
          <div key={pathname} className="animate-swap-in px-5 pt-1 pb-6 sm:px-9 sm:pb-9">
            {children}
          </div>
        </DetailActionsSlot.Provider>
      </section>
    </div>
  );
}
