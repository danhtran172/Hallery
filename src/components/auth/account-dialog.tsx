"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon, type IconName } from "@/components/icons";
import { ModalFrame } from "@/components/modal-frame";
import { EmailCodeField, FormMessage, PasswordField } from "@/components/auth/fields";
import { EMAIL_CODE_LENGTH, NEW_PASSWORD_MIN, USERNAME_PATTERN, type Account } from "@/lib/auth/account-types";
import {
  authRequest,
  errorMessage,
  resendAvailableAtOf,
  signOut,
  type AccountResponse,
  type CodeSentResponse,
} from "@/lib/auth/client";

type Section = "username" | "email" | "password";
type Feedback = { section: Section; kind: "error" | "success"; message: string } | null;

/**
 * Account settings — QuestLog's AccountDialog. Every change is confirmed with a 6-digit
 * code sent to the account's email: the first press of "Lưu" sends it, the second (or the
 * sixth digit) verifies it and saves. One section edits at a time.
 */
export function AccountDialog({ account: initial, onClose }: { account: Account; onClose: () => void }) {
  const router = useRouter();
  const [account, setAccount] = useState(initial);
  const [editing, setEditing] = useState<Section | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const [username, setUsername] = useState(initial.username ?? "");
  const [email, setEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);

  const [code, setCode] = useState("");
  const [resendAvailableAt, setResendAvailableAt] = useState<string | null>(null);
  const [codeSending, setCodeSending] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const fail = (section: Section, message: string) => setFeedback({ section, kind: "error", message });

  function startEditing(section: Section) {
    setEditing(section);
    setConfirming(false);
    setCode("");
    setFeedback(null);
    setUsername(account.username ?? "");
    setEmail("");
    setNewPassword("");
    setPasswordConfirmation("");
    window.setTimeout(() => fieldRef.current?.focus(), 0);
  }

  function cancelEditing() {
    if (pending) return;
    setEditing(null);
    setConfirming(false);
    setCode("");
    setFeedback(null);
  }

  /** A changed value invalidates a code requested for the old one. */
  function edited() {
    setFeedback(null);
    if (confirming) {
      setConfirming(false);
      setCode("");
    }
  }

  /** 429 CODE_RESEND_COOLDOWN means the code just sent is still good. */
  async function requestCode(section: Section) {
    setCodeSending(true);
    try {
      const sent = await authRequest<CodeSentResponse>("reauth/email");
      setResendAvailableAt(sent.resendAvailableAt);
    } catch (error) {
      const cooldownUntil = resendAvailableAtOf(error);
      if (cooldownUntil) setResendAvailableAt(cooldownUntil);
      else fail(section, errorMessage(error));
    } finally {
      setCodeSending(false);
    }
  }

  function validate(section: Section): string | null {
    if (section === "username") {
      const trimmed = username.trim();
      if (!USERNAME_PATTERN.test(trimmed)) return "Tên đăng nhập dùng 3–32 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới.";
      if (trimmed === account.username) return "Hãy thay đổi giá trị trước khi lưu.";
    } else if (section === "email") {
      const trimmed = email.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return "Nhập địa chỉ email hợp lệ.";
      if (trimmed.toLowerCase() === account.email.toLowerCase()) return "Hãy thay đổi giá trị trước khi lưu.";
    } else {
      if (newPassword.length < NEW_PASSWORD_MIN) return `Dùng ít nhất ${NEW_PASSWORD_MIN} ký tự.`;
      if (newPassword !== passwordConfirmation) return "Hai mật khẩu không khớp.";
    }
    return null;
  }

  async function submit(event: React.FormEvent<HTMLFormElement>, section: Section) {
    event.preventDefault();
    setFeedback(null);
    const problem = validate(section);
    if (problem) {
      fail(section, problem);
      fieldRef.current?.focus();
      return;
    }

    if (!confirming) {
      setConfirming(true);
      void requestCode(section);
      window.setTimeout(() => codeRef.current?.focus(), 0);
      return;
    }
    if (code.length !== EMAIL_CODE_LENGTH) {
      fail(section, "Nhập đủ 6 số của mã.");
      codeRef.current?.focus();
      return;
    }

    setPending(true);
    try {
      const { reauthTicket } = await authRequest<{ reauthTicket: string }>("reauth/verify", { code });
      let message: string;
      if (section === "username") {
        const result = await authRequest<AccountResponse>("account/username", { username: username.trim(), reauthTicket }, "PATCH");
        setAccount(result.account);
        message = "Đã cập nhật tên đăng nhập.";
      } else if (section === "email") {
        const result = await authRequest<{ email: string }>("account/email-change", { email: email.trim(), reauthTicket });
        message = `Đã gửi email xác nhận tới ${result.email}. Email mới có hiệu lực sau khi bạn bấm liên kết trong thư; tới lúc đó email cũ vẫn dùng được.`;
      } else {
        const result = await authRequest<AccountResponse>("change-password", { newPassword, reauthTicket });
        setAccount(result.account);
        message = account.hasPassword ? "Đã cập nhật mật khẩu." : "Đã đặt mật khẩu.";
      }
      setEditing(null);
      setConfirming(false);
      setCode("");
      setFeedback({ section, kind: "success", message });
      router.refresh();
    } catch (error) {
      setCode("");
      fail(section, errorMessage(error));
      window.setTimeout(() => codeRef.current?.focus(), 0);
    } finally {
      setPending(false);
    }
  }

  const codeHint = codeSending ? "Đang gửi mã tới email của bạn…" : `Nhập mã 6 số vừa gửi tới ${account.email}.`;

  const codeStep = (section: Section) =>
    confirming && (
      <div className="rounded-2xl bg-brand-soft/60 p-3.5">
        <p className="mb-3 text-xs text-ink-soft">{codeHint}</p>
        <EmailCodeField
          id={`${section}-code`}
          inputRef={codeRef}
          value={code}
          disabled={pending}
          onChange={(value) => {
            setCode(value);
            setFeedback(null);
          }}
          resendAvailableAt={resendAvailableAt}
          onResend={() => requestCode(section)}
        />
      </div>
    );

  const actions = (
    <div className="flex justify-end gap-2">
      <button type="button" onClick={cancelEditing} disabled={pending} className="btn btn-secondary btn-sm">
        Huỷ
      </button>
      <button type="submit" disabled={pending} className="btn btn-primary btn-sm">
        {pending && <Icon name="refresh" className="animate-spin" />}
        {confirming ? "Xác nhận lưu" : "Lưu"}
      </button>
    </div>
  );

  const sectionFeedback = (section: Section) =>
    feedback?.section === section && <FormMessage kind={feedback.kind}>{feedback.message}</FormMessage>;

  return (
    <ModalFrame title="Tài khoản" subtitle="Quản lý danh tính và bảo mật đăng nhập." onClose={() => !pending && onClose()} width="max-w-lg">
      <div className="mb-4 flex items-center gap-3 rounded-2xl bg-subtle px-4 py-3">
        <Avatar name={account.username ?? account.email} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-ink">{account.username}</p>
          <p className="truncate text-xs text-muted">{account.email}</p>
        </div>
        <span className="rounded-full bg-surface px-2.5 py-1 text-[11px] font-medium tracking-wide text-muted uppercase ring-1 ring-line">
          {account.role}
        </span>
      </div>

      <div className="flex flex-col gap-3">
        <SectionCard
          icon="tag"
          title="Tên đăng nhập"
          description="Dùng để nhận diện tài khoản và đăng nhập Hallery."
          canEdit={editing === null}
          onEdit={() => startEditing("username")}
        >
          {editing === "username" ? (
            <form onSubmit={(event) => submit(event, "username")} noValidate className="flex flex-col gap-3">
              <div>
                <label className="field-label" htmlFor="account-username">
                  Tên đăng nhập
                </label>
                <input
                  ref={fieldRef}
                  id="account-username"
                  autoComplete="username"
                  maxLength={32}
                  value={username}
                  onChange={(event) => {
                    setUsername(event.target.value);
                    edited();
                  }}
                  className="input"
                />
                <span className="field-hint">3–32 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới.</span>
              </div>
              {codeStep("username")}
              {sectionFeedback("username")}
              {actions}
            </form>
          ) : (
            <>
              <p className="truncate text-sm font-medium text-ink">{account.username}</p>
              {sectionFeedback("username")}
            </>
          )}
        </SectionCard>

        <SectionCard
          icon="link"
          title="Email"
          description="Email hiện tại vẫn có hiệu lực cho đến khi địa chỉ mới được xác nhận."
          canEdit={editing === null}
          onEdit={() => startEditing("email")}
        >
          {editing === "email" ? (
            <form onSubmit={(event) => submit(event, "email")} noValidate className="flex flex-col gap-3">
              <div>
                <label className="field-label" htmlFor="account-email">
                  Email mới
                </label>
                <input
                  ref={fieldRef}
                  id="account-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    edited();
                  }}
                  className="input"
                />
              </div>
              {codeStep("email")}
              {sectionFeedback("email")}
              {actions}
            </form>
          ) : (
            <>
              <p className="truncate text-sm font-medium text-ink">{account.email}</p>
              {sectionFeedback("email")}
            </>
          )}
        </SectionCard>

        <SectionCard
          icon="key"
          title={account.hasPassword ? "Mật khẩu" : "Đặt mật khẩu"}
          description={
            account.hasPassword
              ? "Dùng mật khẩu riêng mà bạn không sử dụng ở nơi khác."
              : "Tài khoản đang dùng Google. Thêm mật khẩu để đăng nhập được bằng tên đăng nhập hoặc email."
          }
          canEdit={editing === null}
          onEdit={() => startEditing("password")}
        >
          {editing === "password" ? (
            <form onSubmit={(event) => submit(event, "password")} noValidate className="flex flex-col gap-3">
              <PasswordField
                id="account-new-password"
                label="Mật khẩu mới"
                value={newPassword}
                onChange={(value) => {
                  setNewPassword(value);
                  edited();
                }}
                autoComplete="new-password"
                inputRef={fieldRef}
                visible={passwordVisible}
                onToggleVisible={() => setPasswordVisible((value) => !value)}
                hint={`Dùng ít nhất ${NEW_PASSWORD_MIN} ký tự.`}
              />
              <PasswordField
                id="account-password-confirmation"
                label="Nhập lại mật khẩu"
                value={passwordConfirmation}
                onChange={(value) => {
                  setPasswordConfirmation(value);
                  edited();
                }}
                autoComplete="new-password"
                visible={passwordVisible}
                onToggleVisible={() => setPasswordVisible((value) => !value)}
              />
              {codeStep("password")}
              {sectionFeedback("password")}
              {actions}
            </form>
          ) : (
            <>
              {account.hasPassword ? (
                <p className="text-sm font-medium tracking-[0.2em] text-ink">
                  <span aria-hidden="true">••••••••••••</span>
                  <span className="sr-only">Mật khẩu đang được ẩn</span>
                </p>
              ) : (
                <p className="text-sm text-muted">Chưa có mật khẩu</p>
              )}
              {sectionFeedback("password")}
            </>
          )}
        </SectionCard>

        <div className="flex flex-col gap-3 rounded-2xl bg-danger-soft/50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-medium text-ink">Đăng xuất</h3>
            <p className="mt-0.5 text-xs text-muted">Kết thúc phiên đăng nhập trên thiết bị này.</p>
          </div>
          <button
            type="button"
            disabled={signingOut || pending}
            onClick={() => {
              setSigningOut(true);
              void signOut();
            }}
            className="btn btn-danger btn-sm"
          >
            {signingOut && <Icon name="refresh" className="animate-spin" />}
            Đăng xuất
          </button>
        </div>
      </div>
    </ModalFrame>
  );
}

function SectionCard({
  icon,
  title,
  description,
  canEdit,
  onEdit,
  children,
}: {
  icon: IconName;
  title: string;
  description: string;
  canEdit: boolean;
  onEdit: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl p-4 ring-1 ring-line">
      <div className="flex items-start gap-3">
        <Icon name={icon} className="mt-0.5 size-4 shrink-0 text-brand" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-ink">{title}</h3>
          <p className="mt-0.5 text-xs text-muted">{description}</p>
        </div>
        {canEdit && (
          <button type="button" onClick={onEdit} aria-label={`Sửa ${title.toLowerCase()}`} className="btn btn-ghost btn-sm btn-icon">
            <Icon name="pencil" />
          </button>
        )}
      </div>
      <div className="mt-3 flex flex-col gap-3 border-t border-line pt-3">{children}</div>
    </section>
  );
}

/** The first letter of the username on the accent colour. */
export function Avatar({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  const letter = name.trim().charAt(0).toUpperCase() || "?";
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-full bg-brand font-semibold text-on-brand ${
        size === "sm" ? "size-6 text-[11px]" : "size-9 text-sm"
      }`}
    >
      {letter}
    </span>
  );
}
