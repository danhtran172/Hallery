"use client";

import { useRef, useState } from "react";
import { Icon, LogoMark } from "@/components/icons";
import { FormMessage, GoogleMark, PasswordField } from "@/components/auth/fields";
import { NEW_PASSWORD_MIN, USERNAME_PATTERN, type Account } from "@/lib/auth/account-types";
import { authRequest, errorMessage, signOut, type AccountResponse } from "@/lib/auth/client";

function Frame({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-1 items-center justify-center px-4 py-8">
      <section className="panel w-full max-w-[25rem] p-6 shadow-pop sm:p-7" aria-labelledby="onboarding-title">
        <LogoMark className="mb-4 size-8 text-ink" />
        <h1 id="onboarding-title" className="display text-2xl text-ink">
          {title}
        </h1>
        <p className="mt-1.5 text-sm text-muted">{description}</p>
        {children}
      </section>
    </main>
  );
}

function SignOutLink({ disabled }: { disabled?: boolean }) {
  const [pending, setPending] = useState(false);
  return (
    <button
      type="button"
      disabled={disabled || pending}
      onClick={() => {
        setPending(true);
        void signOut();
      }}
      className="btn btn-ghost btn-sm mt-3 -ml-3 text-muted"
    >
      <Icon name="arrow-left" />
      Đăng xuất
    </button>
  );
}

/**
 * The last step of a Google sign-up: the account has no username yet. The server refuses
 * every gallery page and action until one is claimed, so there is no way around this screen.
 */
export function UsernameClaimScreen({ account }: { account: Account }) {
  const [username, setUsername] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const trimmed = username.trim();
    if (!USERNAME_PATTERN.test(trimmed)) {
      setError("Tên đăng nhập dùng 3–32 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới.");
      inputRef.current?.focus();
      return;
    }
    setPending(true);
    try {
      await authRequest<AccountResponse>("account/username-claim", { username: trimmed });
      window.location.reload();
    } catch (claimError) {
      setError(errorMessage(claimError));
      setPending(false);
      inputRef.current?.focus();
    }
  }

  return (
    <Frame title="Chọn tên đăng nhập" description="Hallery dùng tên này để nhận diện bạn, và bạn có thể đăng nhập bằng nó.">
      <p className="mt-5 flex items-center gap-2 rounded-xl bg-subtle px-3.5 py-2.5 text-sm text-muted">
        <GoogleMark className="size-4 shrink-0" />
        <span className="min-w-0 truncate">
          Đã đăng nhập Google với <b className="font-medium text-ink">{account.email}</b>
        </span>
      </p>
      <form onSubmit={submit} noValidate aria-busy={pending} className="mt-5 flex flex-col gap-4">
        <div>
          <label className="field-label" htmlFor="claim-username">
            Tên đăng nhập
          </label>
          <input
            ref={inputRef}
            id="claim-username"
            name="username"
            autoComplete="username"
            autoFocus
            maxLength={32}
            value={username}
            onChange={(event) => {
              setUsername(event.target.value);
              setError(null);
            }}
            aria-invalid={Boolean(error)}
            aria-describedby="claim-username-hint"
            className="input"
          />
          <span id="claim-username-hint" className="field-hint">
            3–32 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới.
          </span>
        </div>
        <FormMessage>{error}</FormMessage>
        <button type="submit" disabled={pending} className="btn btn-primary h-10 w-full">
          {pending && <Icon name="refresh" className="animate-spin" />}
          Tiếp tục
        </button>
      </form>
      <SignOutLink disabled={pending} />
    </Frame>
  );
}

/**
 * The bootstrap administrator signs in with a temporary password and must replace it before
 * anything else. Proven by the current password here — the one case that skips the emailed code.
 */
export function PasswordChangeScreen({ account }: { account: Account }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!currentPassword || newPassword.length < NEW_PASSWORD_MIN) {
      setError(`Nhập mật khẩu hiện tại, và mật khẩu mới có ít nhất ${NEW_PASSWORD_MIN} ký tự.`);
      return;
    }
    if (newPassword !== confirmation) {
      setError("Hai mật khẩu không khớp.");
      return;
    }
    setPending(true);
    try {
      await authRequest<AccountResponse>("change-password", { currentPassword, newPassword });
      window.location.reload();
    } catch (changeError) {
      setError(errorMessage(changeError));
      setPending(false);
    }
  }

  return (
    <Frame
      title="Thay mật khẩu tạm"
      description={`${account.username ?? account.email}: mật khẩu tạm này không dùng để vào gallery được. Hãy đặt mật khẩu riêng ngay bây giờ.`}
    >
      <form onSubmit={submit} noValidate aria-busy={pending} className="mt-5 flex flex-col gap-4">
        <PasswordField id="current-password" label="Mật khẩu hiện tại" value={currentPassword} onChange={setCurrentPassword} />
        <PasswordField
          id="new-password"
          label="Mật khẩu mới"
          value={newPassword}
          onChange={setNewPassword}
          autoComplete="new-password"
          visible={visible}
          onToggleVisible={() => setVisible((value) => !value)}
          hint={`Dùng ít nhất ${NEW_PASSWORD_MIN} ký tự.`}
        />
        <PasswordField
          id="confirm-password"
          label="Nhập lại mật khẩu"
          value={confirmation}
          onChange={setConfirmation}
          autoComplete="new-password"
          visible={visible}
          onToggleVisible={() => setVisible((value) => !value)}
        />
        <FormMessage>{error}</FormMessage>
        <button type="submit" disabled={pending} className="btn btn-primary h-10 w-full">
          {pending ? <Icon name="refresh" className="animate-spin" /> : <Icon name="key" />}
          Đổi mật khẩu
        </button>
      </form>
      <SignOutLink disabled={pending} />
    </Frame>
  );
}
