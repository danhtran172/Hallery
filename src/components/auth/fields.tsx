"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import { Icon } from "@/components/icons";
import { EMAIL_CODE_LENGTH, normalizeEmailCode } from "@/lib/auth/account-types";

function assignRef<T>(ref: Ref<T> | undefined, value: T) {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as { current: T }).current = value;
}

/** A password input with a show/hide toggle. */
export function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete = "current-password",
  hint,
  inputRef,
  visible,
  onToggleVisible,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: "current-password" | "new-password";
  hint?: string;
  inputRef?: Ref<HTMLInputElement>;
  /** Shared visibility for a password and its confirmation; omit for a field of its own. */
  visible?: boolean;
  onToggleVisible?: () => void;
}) {
  const [ownVisible, setOwnVisible] = useState(false);
  const shown = visible ?? ownVisible;
  const toggle = onToggleVisible ?? (() => setOwnVisible((current) => !current));

  return (
    <div>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          name={id}
          type={shown ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className="input pr-11"
        />
        <button
          type="button"
          onClick={toggle}
          aria-label={shown ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
          aria-pressed={shown}
          className={`btn btn-ghost btn-sm btn-icon absolute top-1 right-1 ${shown ? "text-brand" : "text-muted"}`}
        >
          <Icon name="eye" />
        </button>
      </div>
      {hint && (
        <span id={`${id}-hint`} className="field-hint">
          {hint}
        </span>
      )}
    </div>
  );
}

function secondsUntil(iso: string | null, now: number): number {
  if (!iso) return 0;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - now) / 1000)) : 0;
}

/**
 * The 6-digit emailed code, with a resend button that counts down. Six digits — typed or
 * pasted — submit the form around it on their own.
 */
export function EmailCodeField({
  id,
  label = "Mã 6 số",
  value,
  onChange,
  resendAvailableAt,
  onResend,
  inputRef,
  disabled,
}: {
  id: string;
  label?: string;
  value: string;
  onChange: (value: string) => void;
  resendAvailableAt: string | null;
  onResend: () => Promise<void>;
  inputRef?: Ref<HTMLInputElement>;
  /** The form is being sent: do not submit it a second time. */
  disabled?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [resending, setResending] = useState(false);
  const ownRef = useRef<HTMLInputElement | null>(null);
  const remaining = secondsUntil(resendAvailableAt, now);

  useEffect(() => {
    // A fresh deadline restarts the countdown from the real clock.
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [resendAvailableAt]);

  const change = (raw: string) => {
    const next = normalizeEmailCode(raw);
    onChange(next);
    if (next.length === EMAIL_CODE_LENGTH && value.length !== EMAIL_CODE_LENGTH && !disabled) {
      // Let React commit the value before the form handler reads it.
      window.setTimeout(() => ownRef.current?.form?.requestSubmit(), 0);
    }
  };

  const resend = async () => {
    setResending(true);
    try {
      await onResend();
    } finally {
      setResending(false);
      setNow(Date.now());
    }
  };

  return (
    <div>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <input
        ref={(element) => {
          ownRef.current = element;
          assignRef(inputRef, element);
        }}
        id={id}
        name={id}
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder={"•".repeat(EMAIL_CODE_LENGTH)}
        value={value}
        readOnly={disabled}
        onChange={(event) => change(event.target.value)}
        aria-describedby={`${id}-resend`}
        className="input h-12 text-center font-mono text-xl tracking-[0.45em]"
      />
      <div className="mt-1.5 flex justify-end">
        <button
          type="button"
          onClick={() => void resend()}
          disabled={remaining > 0 || resending}
          className="btn btn-ghost btn-sm text-brand-ink disabled:text-faint"
        >
          <Icon name="refresh" className={resending ? "animate-spin" : undefined} />
          <span id={`${id}-resend`}>{remaining > 0 ? `Gửi lại sau ${remaining} giây` : "Gửi mã mới"}</span>
        </button>
      </div>
    </div>
  );
}

/** An error or success line under a form. */
export function FormMessage({ kind = "error", children }: { kind?: "error" | "success"; children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p
      role={kind === "error" ? "alert" : "status"}
      className={`flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-sm ${
        kind === "error" ? "bg-danger-soft text-danger" : "bg-brand-soft text-brand-ink"
      }`}
    >
      <Icon name={kind === "error" ? "alert" : "check"} className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** Google's multi-colour "G", bundled rather than fetched. */
export function GoogleMark({ className = "size-[18px]" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false" className={className}>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
