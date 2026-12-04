"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/** Below this the bar is still near its resting place, so it never hides. */
const START_AFTER = 320;
/** Scroll jitter smaller than this is not a change of direction. */
const THRESHOLD = 10;

/**
 * The Gallery's sticky bar, out of the way while it is not wanted: scrolling down through
 * cards slides it off, and the first scroll back up — or reaching for it with the keyboard —
 * brings it back. It stays put while a menu hanging from it is open or a field in it has
 * the focus, so nothing is ever pulled from under the pointer.
 *
 * Only where the bar is sticky (md and up; see `.auto-hide-bar` in globals.css) — on a phone
 * it scrolls away with the page like everything else.
 */
export function AutoHideBar({ className = "", children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let last = window.scrollY;

    const busy = () => {
      const bar = ref.current;
      if (!bar) return false;
      return bar.contains(document.activeElement) || bar.querySelector("[aria-expanded=true]") !== null;
    };

    // Scroll events already arrive once per frame; this reads one number and, only when the
    // direction really changed, sets one flag.
    const onScroll = () => {
      const y = window.scrollY;
      const delta = y - last;
      if (Math.abs(delta) < THRESHOLD) return;
      last = y;
      setHidden(delta > 0 && y >= START_AFTER && !busy());
    };
    // "/" focuses the search box; any focus inside means the bar is wanted.
    const onFocusIn = (event: FocusEvent) => {
      if (ref.current?.contains(event.target as Node)) setHidden(false);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("focusin", onFocusIn);
    return () => {
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, []);

  return (
    <div ref={ref} data-hidden={hidden} className={`auto-hide-bar ${className}`}>
      {children}
    </div>
  );
}
