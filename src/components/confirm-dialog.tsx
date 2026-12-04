"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "@/components/icons";

export type ConfirmOptions = {
  /** The question, in one line. */
  title: string;
  /** What will be lost or kept — the part worth reading before answering. */
  body?: string;
  /** The button that goes ahead; names the action ("Xoá view"), never just "OK". */
  confirm?: string;
  cancel?: string;
  /** Going ahead destroys something: the button turns red and focus starts on "Huỷ". */
  danger?: boolean;
};

type Pending = ConfirmOptions & { id: number; resolve: (answer: boolean) => void };

let pending: Pending | null = null;
let listeners: (() => void)[] = [];
let nextId = 1;

function emit() {
  listeners.forEach((callback) => callback());
}

/**
 * Asks before something that cannot be taken back, in the app's own dialog rather than the
 * browser's grey box. Resolves true only when the reader presses the confirming button.
 *
 * One question at a time: asking again while one is open answers the first with "no".
 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  pending?.resolve(false);
  return new Promise<boolean>((resolve) => {
    pending = { ...options, id: nextId++, resolve };
    emit();
  });
}

/** The question every editor asks before closing over unsaved changes. */
export function confirmDiscard(body = "Những gì vừa chỉnh sẽ mất."): Promise<boolean> {
  return confirmDialog({
    title: "Bỏ các thay đổi chưa lưu?",
    body,
    confirm: "Bỏ thay đổi",
    cancel: "Sửa tiếp",
    danger: true,
  });
}

/** True while a question is on screen — whatever sits underneath leaves Escape to it. */
export function isConfirmOpen(): boolean {
  return pending !== null;
}

const store = {
  subscribe(callback: () => void) {
    listeners.push(callback);
    return () => {
      listeners = listeners.filter((entry) => entry !== callback);
    };
  },
  get: () => pending,
  getServer: () => null,
};

/** How long the dialog takes to leave; the answer waits for it so nothing snaps. */
const LEAVE_MS = 120;

export function ConfirmHost() {
  const current = useSyncExternalStore(store.subscribe, store.get, store.getServer);
  const [leaving, setLeaving] = useState<number | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  function answer(value: boolean) {
    const question = pending;
    if (!question || leaving === question.id) return;
    setLeaving(question.id);
    window.setTimeout(() => {
      // Still the same question: a newer one would already have answered this as "no".
      if (pending === question) {
        pending = null;
        emit();
      }
      question.resolve(value);
    }, LEAVE_MS);
  }
  const latestAnswer = useRef(answer);
  useEffect(() => {
    latestAnswer.current = answer;
  });

  // Listening from the moment the app loads, not from when a question opens: capture
  // listeners on window run in the order they were added, and a dialog opened earlier would
  // otherwise take Escape first and close itself underneath the question.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pending) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        latestAnswer.current(false);
      } else if (event.key === "Tab") {
        // Two buttons: keep the focus between them.
        event.preventDefault();
        const next = document.activeElement === confirmRef.current ? cancelRef.current : confirmRef.current;
        next?.focus();
      } else if (event.key !== "Enter" && event.key !== " ") {
        // Shortcuts of the page underneath (←/→ in the item popup, "/" to search) stay quiet.
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const openId = current?.id ?? null;
  useEffect(() => {
    if (openId === null) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    // A destructive question starts on the safe answer, so a stray Enter keeps everything.
    (pending?.danger ? cancelRef : confirmRef).current?.focus({ preventScroll: true });
    return () => previousFocus?.focus?.({ preventScroll: true });
  }, [openId]);

  if (!current) return null;
  const isLeaving = leaving === current.id;

  return (
    <div
      role="presentation"
      data-confirm-dialog
      className={`fixed inset-0 z-[80] flex items-end justify-center bg-scrim p-3 backdrop-blur-[2px] sm:items-center sm:p-8 ${
        isLeaving ? "animate-fade-out" : "animate-fade-in"
      }`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) answer(false);
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby={current.body ? "confirm-body" : undefined}
        className={`w-full max-w-sm rounded-[1.75rem] bg-surface p-5 shadow-pop ring-1 ring-line sm:p-6 ${
          isLeaving ? "animate-sink-out" : "animate-rise-in"
        }`}
      >
        <div className="flex items-start gap-3.5">
          <span
            className={`flex size-10 shrink-0 items-center justify-center rounded-2xl ${
              current.danger ? "bg-danger-soft text-danger" : "bg-brand-soft text-brand-ink"
            }`}
          >
            <Icon name={current.danger ? "trash" : "alert"} className="size-5" />
          </span>
          <div className="min-w-0 pt-0.5">
            <h2 id="confirm-title" className="text-[15px] leading-snug font-semibold break-words text-ink">
              {current.title}
            </h2>
            {current.body && (
              <p id="confirm-body" className="mt-1.5 text-sm leading-relaxed break-words text-muted">
                {current.body}
              </p>
            )}
          </div>
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button ref={cancelRef} type="button" onClick={() => answer(false)} className="btn btn-secondary">
            {current.cancel ?? "Huỷ"}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => answer(true)}
            className={`btn ${current.danger ? "bg-danger text-surface shadow-xs hover:brightness-95" : "btn-primary"}`}
          >
            {current.confirm ?? "Đồng ý"}
          </button>
        </div>
      </div>
    </div>
  );
}
