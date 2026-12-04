"use client";

import { useEffect } from "react";
import { confirmDialog } from "@/components/confirm-dialog";

/**
 * Asks before a link takes the reader away from unsaved changes — settings tabs, the back
 * link, the sidebar — and lets the browser ask for a closed tab or a reload.
 *
 * The click is held while the question is open, then repeated if the answer is "leave":
 * a link cannot wait for an answer, so it is stopped first and followed afterwards.
 */
export function useLeaveGuard(dirty: boolean, body: string) {
  useEffect(() => {
    if (!dirty) return;
    let allowed = false;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!allowed) event.preventDefault();
    };
    const onClick = (event: MouseEvent) => {
      if (allowed) return;
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!anchor || anchor.getAttribute("target") === "_blank") return;
      // Opening it in another tab leaves this page, and its changes, where they are.
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      void confirmDialog({
        title: "Rời trang và bỏ thay đổi chưa lưu?",
        body,
        confirm: "Rời trang",
        cancel: "Ở lại",
        danger: true,
      }).then((leave) => {
        if (!leave || !anchor.isConnected) return;
        allowed = true;
        anchor.click();
      });
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty, body]);
}
