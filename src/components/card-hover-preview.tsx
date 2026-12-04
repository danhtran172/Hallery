"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** How long the pointer rests on a card before its preview opens. */
const OPEN_DELAY = 450;
/** Moving on to the next card while a preview is open shows the next one almost at once. */
const WARM_DELAY = 60;
const WARM_WINDOW = 500;
const PANEL_WIDTH = 340;
const GAP = 12;
const MARGIN = 8;

let lastClosedAt = 0;

/**
 * The hover preview of a card. Sits inside the card as an empty marker and listens on the
 * card itself; the panel goes into a portal so the card's rounding and stacking cannot clip
 * it. It only opens for a real mouse — a phone has no hover, and a tap opens the item.
 *
 * The panel ignores the pointer: it is a glance, and it must never sit between the
 * pointer and the next card.
 */
export function CardHoverPreview({ children }: { children: ReactNode }) {
  const markerRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);

  useEffect(() => {
    const card = markerRef.current?.parentElement;
    if (!card || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let open = false;

    const close = () => {
      clearTimeout(timer);
      if (open) lastClosedAt = Date.now();
      open = false;
      setAnchor(null);
    };
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.buttons) return;
      clearTimeout(timer);
      const delay = Date.now() - lastClosedAt < WARM_WINDOW ? WARM_DELAY : OPEN_DELAY;
      timer = setTimeout(() => {
        open = true;
        setAnchor(card.getBoundingClientRect());
      }, delay);
    };

    card.addEventListener("pointerenter", enter);
    card.addEventListener("pointerleave", close);
    // A press opens the item or starts a Ctrl-drag of the cover; either way the glance is over.
    card.addEventListener("pointerdown", close);
    window.addEventListener("scroll", close, { passive: true, capture: true });
    window.addEventListener("blur", close);
    return () => {
      clearTimeout(timer);
      card.removeEventListener("pointerenter", enter);
      card.removeEventListener("pointerleave", close);
      card.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", close, { capture: true });
      window.removeEventListener("blur", close);
    };
  }, []);

  // Placed after it has drawn, because its height depends on what it holds: beside the
  // card where there is room, otherwise over the other side, kept inside the window.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const width = Math.min(PANEL_WIDTH, window.innerWidth - MARGIN * 2);
    const height = panel.offsetHeight;
    let left = anchor.right + GAP;
    if (left + width > window.innerWidth - MARGIN) left = anchor.left - GAP - width;
    if (left < MARGIN) left = Math.min(Math.max(MARGIN, anchor.left), window.innerWidth - MARGIN - width);
    const top = Math.min(Math.max(MARGIN, anchor.top), Math.max(MARGIN, window.innerHeight - MARGIN - height));
    panel.style.width = `${width}px`;
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.visibility = "visible";
  }, [anchor]);

  return (
    <>
      <span ref={markerRef} hidden />
      {anchor &&
        createPortal(
          <div ref={panelRef} role="tooltip" className="card-preview" style={{ visibility: "hidden" }}>
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
