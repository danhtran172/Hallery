"use client";

import { useSyncExternalStore } from "react";
import { Icon } from "@/components/icons";

type ToastAction = { label: string; run: () => void };
type Toast = { id: number; message: string; tone: "info" | "error"; action?: ToastAction; leaving?: boolean };

let toasts: Toast[] = [];
let listeners: (() => void)[] = [];
let nextId = 1;

/** How long a toast takes to leave (`hallery-toast-out`). */
const LEAVE_MS = 160;

function emit() {
  listeners.forEach((callback) => callback());
}

function dismiss(id: number) {
  const entry = toasts.find((toast) => toast.id === id);
  if (!entry || entry.leaving) return;
  // Marked first so it can animate out, removed once it has.
  toasts = toasts.map((toast) => (toast.id === id ? { ...toast, leaving: true } : toast));
  emit();
  window.setTimeout(() => {
    toasts = toasts.filter((toast) => toast.id !== id);
    emit();
  }, LEAVE_MS);
}

/**
 * A short message in the corner — for actions that happen away from any form, where there
 * is nowhere else to say that something worked or did not (sidebar moves, trash, sync).
 *
 * With an `action` it is also the way back: something reversible is done at once and the
 * toast offers "Hoàn tác", instead of a question asked before every such action.
 */
export function toast(message: string, tone: Toast["tone"] = "info", action?: ToastAction) {
  const id = nextId++;
  toasts = [...toasts.slice(-2), { id, message, tone, action }];
  emit();
  // An undo needs time to be noticed and reached.
  window.setTimeout(() => dismiss(id), tone === "error" ? 7000 : action ? 6500 : 3500);
}

// One shared empty list: React compares snapshots by identity, and a fresh [] per call reads
// as a store that never settles.
const NONE: Toast[] = [];

const store = {
  subscribe(callback: () => void) {
    listeners.push(callback);
    return () => {
      listeners = listeners.filter((entry) => entry !== callback);
    };
  },
  get: () => toasts,
  getServer: () => NONE,
};

export function Toaster() {
  const list = useSyncExternalStore(store.subscribe, store.get, store.getServer);
  if (list.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 bottom-3 z-[70] flex flex-col items-center gap-2 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:items-end"
    >
      {list.map((entry) => (
        <div
          key={entry.id}
          role={entry.tone === "error" ? "alert" : "status"}
          style={entry.leaving ? { animation: `hallery-toast-out ${LEAVE_MS}ms var(--ease-leave) both` } : undefined}
          className={`pointer-events-auto flex max-w-sm items-center gap-2.5 rounded-2xl py-2.5 pr-2.5 pl-4 text-sm shadow-pop ring-1 ${
            entry.leaving ? "" : "animate-rise-in"
          } ${entry.tone === "error" ? "bg-danger-soft text-danger ring-danger/20" : "bg-ink text-surface ring-ink"}`}
        >
          <Icon name={entry.tone === "error" ? "alert" : "check"} className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 py-0.5 leading-snug">{entry.message}</span>
          {entry.action && (
            <button
              type="button"
              onClick={() => {
                entry.action?.run();
                dismiss(entry.id);
              }}
              className="shrink-0 rounded-full bg-surface/15 px-3 py-1 text-xs font-medium transition-colors hover:bg-surface/25"
            >
              {entry.action.label}
            </button>
          )}
          <button
            type="button"
            onClick={() => dismiss(entry.id)}
            aria-label="Đóng thông báo"
            className="shrink-0 rounded-full p-1 opacity-60 transition-opacity hover:opacity-100"
          >
            <Icon name="x" className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
