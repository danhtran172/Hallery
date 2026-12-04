"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/** A navigation that lands sooner than this never shows the bar at all. */
const SHOW_AFTER_MS = 140;
/** Nothing loads this long; a bar still running then is a click that went nowhere. */
const GIVE_UP_MS = 12_000;

/**
 * A hairline across the top of the window while a page is on its way.
 *
 * Every page here renders on the server — a gallery reads its whole snapshot — so a click on
 * a link can take a moment during which nothing moved. Links in the sidebar spin, cards dim;
 * this covers every other link with one quiet signal, and only when the wait is long enough
 * to notice.
 */
export function NavProgress() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const here = `${pathname}?${search}`;
  const [phase, setPhase] = useState<"idle" | "loading" | "done">("idle");

  // The address changed: whatever was loading has arrived.
  const [last, setLast] = useState(here);
  if (last !== here) {
    setLast(here);
    if (phase === "loading") setPhase("done");
  }

  // A navigation that already landed must not start the bar it was about to show.
  const pending = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(pending.current);
  }, [here]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      // The same page (or only a #hash on it) is not a wait.
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      window.clearTimeout(pending.current);
      pending.current = window.setTimeout(() => setPhase("loading"), SHOW_AFTER_MS);
    };
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      window.clearTimeout(pending.current);
    };
  }, []);

  // "done" fills the bar and fades it; then it is put away. "loading" gives up eventually.
  useEffect(() => {
    if (phase === "idle") return;
    const timer = window.setTimeout(() => setPhase("idle"), phase === "done" ? 320 : GIVE_UP_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === "idle") return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-[90] h-0.5">
      <div className="nav-progress h-full origin-left bg-brand" data-phase={phase} />
    </div>
  );
}
