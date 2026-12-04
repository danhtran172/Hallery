"use client";

import { useEffect } from "react";

/** How long a ghost stays: a little past the longest exit below. */
const GHOST_MS = 170;

/**
 * Lets every menu and dialog leave instead of vanishing.
 *
 * React takes a closed popover off the page in the same instant, which leaves nothing to
 * animate — and the app has dozens of them, each `{open && <div className="popover">}`.
 * Rather than teach each one to linger, this watches the page: the moment a `.popover` or a
 * dialog's scrim is removed, a lifeless copy takes its exact place, plays the
 * exit, and is thrown away. The copy is inert and hidden from assistive tech, so for
 * everything but the eye the thing closed when the reader closed it.
 *
 * Only direct removals count: a popover that goes because its whole page went (a
 * navigation) just goes.
 */
export function ExitGhosts() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (!(node instanceof HTMLElement) || node.dataset.ghost) continue;
          // Every dialog in the app is a scrim (`role="presentation"`, `bg-scrim`) around a
          // panel. One that already played its own exit (the item popup, a confirmation)
          // carries `animate-fade-out` and must not play a second one.
          const modal =
            node.getAttribute("role") === "presentation" &&
            node.classList.contains("bg-scrim") &&
            !node.classList.contains("animate-fade-out");
          if (!modal && !node.classList.contains("popover")) continue;
          // A menu closed by `hidden` rather than removal, or one already gone with its parent.
          if (node.hidden || !record.target.isConnected) continue;

          const ghost = node.cloneNode(true) as HTMLElement;
          ghost.dataset.ghost = "true";
          ghost.inert = true;
          ghost.setAttribute("aria-hidden", "true");
          ghost.style.pointerEvents = "none";
          if (modal) {
            ghost.style.animation = "hallery-fade-out 130ms var(--ease-leave) both";
            const panel = ghost.querySelector<HTMLElement>("[role=dialog], [role=alertdialog]");
            if (panel) panel.style.animation = "hallery-sink-out 130ms var(--ease-leave) both";
          } else {
            ghost.style.animation = "hallery-pop-out 110ms var(--ease-leave) both";
          }
          // Where the original stood: same parent, same neighbours, so every `absolute`
          // and `top-full` on it still means what it meant.
          const before = record.nextSibling?.isConnected && record.nextSibling.parentNode === record.target ? record.nextSibling : null;
          record.target.insertBefore(ghost, before);
          window.setTimeout(() => ghost.remove(), GHOST_MS);
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return null;
}
