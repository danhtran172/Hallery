"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { Icon } from "@/components/icons";
import { setUnsaved } from "@/lib/unsaved-guard";
import { saveItem } from "./actions";

/** What the form would send, in order. Equal strings mean the reader changed nothing. */
function serialize(form: HTMLFormElement): string {
  return JSON.stringify(
    [...new FormData(form).entries()].map(([key, value]) => [key, typeof value === "string" ? value : value.name]),
  );
}

/**
 * One field of Card Detail edited where it stands — opened by a double-click on its value,
 * the way QuestLog's detail card works.
 *
 * Enter, ✓ or a press outside the field saves; Escape or "Huỷ" drops it. Only this field's
 * manifest entry is in the form, so the save writes this field and nothing else. A press
 * outside is heard on `document` in the capture phase rather than through `blur`: a date
 * or multi-select is several controls, and moving between them blurs each one.
 */
export function InlineFieldForm({
  galleryId,
  pageId,
  onSaved,
  onClose,
  children,
  multiline = false,
  className = "",
}: {
  galleryId: string;
  pageId: string;
  onSaved: () => void;
  onClose: () => void;
  children: ReactNode;
  /** A textarea keeps Enter for new lines; the hint says Ctrl+Enter instead. */
  multiline?: boolean;
  className?: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const initial = useRef<string | null>(null);
  // Read by the document listener, which outlives any one render.
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    initial.current = serialize(form);
    const first = form.querySelector<HTMLElement>("input:not([type=hidden]), textarea, select");
    first?.focus();
    if (first instanceof HTMLInputElement || first instanceof HTMLTextAreaElement) first.select();
    return () => setUnsaved(false);
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const form = formRef.current;
      if (!form || busy.current) return;
      if (event.target instanceof Node && form.contains(event.target)) return;
      // Runs the browser's own checks first, so "abc" in a number field stays open.
      form.requestSubmit();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const form = event.currentTarget;
    // Nothing changed: close without asking the server, as QuestLog does.
    if (serialize(form) === initial.current) {
      onClose();
      return;
    }
    const data = new FormData(form);
    busy.current = true;
    // A press on the popup's ✕ lands right after this one; the save is already on its way.
    setUnsaved(false);
    startTransition(async () => {
      const result = await saveItem(galleryId, pageId, { error: null }, data);
      busy.current = false;
      if (result.error) {
        setError(result.error);
        setUnsaved(true);
        return;
      }
      // Inside the transition, so the field closes in the same frame its new value shows.
      startTransition(onSaved);
    });
  }

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      onChange={() => setUnsaved(true)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // The popup closes on Escape too; this one belongs to the field.
          event.preventDefault();
          event.stopPropagation();
          if (!busy.current) onClose();
        } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          // A textarea keeps a bare Enter for new lines.
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }
      }}
      className={`flex flex-col gap-2 ${className}`}
    >
      <fieldset disabled={pending} className="contents">
        {children}
      </fieldset>
      {error && (
        <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="submit" disabled={pending} className="btn btn-primary btn-sm">
          <Icon name="check" />
          {pending ? "Đang lưu…" : "Lưu"}
        </button>
        <button type="button" onClick={onClose} disabled={pending} className="btn btn-ghost btn-sm">
          Huỷ
        </button>
        <span className="ml-1 hidden text-xs text-faint sm:inline">
          {multiline ? "Ctrl+Enter" : "Enter"} hoặc bấm ra ngoài để lưu · Esc để huỷ
        </span>
      </div>
    </form>
  );
}
