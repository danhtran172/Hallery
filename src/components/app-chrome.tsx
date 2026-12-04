"use client";

import { Suspense } from "react";
import { CommandPalette } from "@/components/command-palette";
import { ConfirmHost } from "@/components/confirm-dialog";
import { ExitGhosts } from "@/components/exit-ghosts";
import { NavProgress } from "@/components/nav-progress";
import { ServiceWorker } from "@/components/service-worker";
import { Toaster } from "@/components/toaster";

/**
 * Everything app-wide that floats above the pages: the Ctrl+K palette, toasts, confirmations,
 * the loading hairline, the exit animations of menus and dialogs, and the offline worker.
 */
export function AppChrome() {
  return (
    <>
      <CommandPalette />
      <Toaster />
      <ConfirmHost />
      {/* Reads the address's query, which a statically rendered page only has in the browser. */}
      <Suspense fallback={null}>
        <NavProgress />
      </Suspense>
      <ExitGhosts />
      <ServiceWorker />
    </>
  );
}
