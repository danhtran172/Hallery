"use client";

import { useEffect, type RefObject } from "react";

/**
 * Closes a popover on a press outside it or on Escape — the behaviour every menu in the app
 * shares, so each one no longer wires its own listeners.
 */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      // A confirmation asked from inside the popover is part of using it, not a press outside.
      if (event.target instanceof Element && event.target.closest("[data-confirm-dialog]")) return;
      if (!ref.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, open, close]);
}
