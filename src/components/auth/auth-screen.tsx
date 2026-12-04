"use client";

import { useRef, useState } from "react";
import { Icon, LogoMark } from "@/components/icons";
import { EmailCodeField, FormMessage, GoogleMark, PasswordField } from "@/components/auth/fields";
import { EMAIL_CODE_LENGTH, NEW_PASSWORD_MIN } from "@/lib/auth/account-types";
import {
  authRequest,
  errorCode,
  errorMessage,
  resendAvailableAtOf,
  type AccountResponse,
  type CodeSentResponse,
} from "@/lib/auth/client";
import type { PublicAuthConfig } from "@/lib/auth/config";

type Mode = "login" | "signup" | "verifyEmail" | "forgot" | "reset" | "newPassword";

const COPY: Record<Mode, { title: string; description: string; submit: string }> = {
  login: { title: "Chào mừng trở lại", description: "Đăng nhập để mở gallery của bạn.", submit: "Đăng nhập" },
  signup: {
    title: "Tạo Hallery của bạn",
    description: "Kết nối Notion và gallery chỉ thuộc về tài khoản của bạn.",
    submit: "Tạo tài khoản",
  },
  verifyEmail: {
    title: "Kiểm tra email của bạn",
    description: "Nhập mã 6 số vừa gửi tới email để xác nhận tài khoản.",
    submit: "Xác nhận mã",
  },
  forgot: {
    title: "Đặt lại mật khẩu",
    description: "Nhập tên đăng nhập hoặc email, Hallery sẽ gửi mã 6 số qua email.",
    submit: "Gửi mã",
  },
  reset: { title: "Đặt lại mật khẩu", description: "Mã 6 số đã được gửi tới email của tài khoản.", submit: "Xác nhận mã" },
  newPassword: { title: "Đặt lại mật khẩu", description: "Mã đã đúng. Chọn mật khẩu mới cho tài khoản.", submit: "Đặt mật khẩu mới" },
};

const inFlow = (mode: Mode) => mode !== "login" && mode !== "signup";

/**
 * Sign in, create an account, confirm it with the emailed code, and recover a forgotten
 * password — QuestLog's account screen, in Hallery's clothes. A success reloads into the
 * app: the session sits in HttpOnly cookies, so the page itself never holds a token.
 */
export function AuthScreen({
  config,
  next,
  initialError,
}: {
  config: PublicAuthConfig;
  next: string;
  initialError: string | null;
}) {
  const [mode, setMode] = useState<Mode>("login");
  const [identifier, setIdentifier] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState("");
  const [resetTicket, setResetTicket] = useState<string | null>(null);
  const [resendAvailableAt, setResendAvailableAt] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const stepFieldRef = useRef<HTMLInputElement>(null);

  const enterApp = () => {
    setLeaving(true);
    window.location.assign(next);
  };

  /** Login ↔ sign-up: never carry a password from one form into the other. */
  const switchMode = (nextMode: Mode) => {
    setMode(nextMode);
    setError(null);
    setPassword("");
    setConfirmPassword("");
    setCode("");
    setResetTicket(null);
    window.setTimeout(() => firstFieldRef.current?.focus(), 0);
  };

  /** The next step of a flow keeps what was typed. */
  const goTo = (nextMode: Mode) => {
    setMode(nextMode);
    window.setTimeout(() => stepFieldRef.current?.focus(), 0);
  };

  const requestRecoveryCode = async () => {
    await authRequest("password/forgot", { identifier: identifier.trim() });
    setResendAvailableAt(new Date(Date.now() + 60_000).toISOString());
  };

  const resendSignup = async () => {
    setError(null);
    try {
      const sent = await authRequest<CodeSentResponse>("signup/resend", { identifier: identifier.trim() });
      setResendAvailableAt(sent.resendAvailableAt);
    } catch (resendError) {
      setResendAvailableAt(resendAvailableAtOf(resendError));
      setError(errorMessage(resendError));
    }
  };

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!config.configured) {
      setError("Hallery chưa được cấu hình dịch vụ tài khoản.");
      return;
    }
    if ((mode === "login" || mode === "forgot") && !identifier.trim()) {
      setError("Hãy điền đủ các trường bắt buộc.");
      firstFieldRef.current?.focus();
      return;
    }
    if (mode === "login" && !password) {
      setError("Hãy điền đủ các trường bắt buộc.");
      return;
    }
    if (mode === "signup") {
      if (!username.trim() || !email.trim() || !password) {
        setError("Hãy điền đủ các trường bắt buộc.");
        firstFieldRef.current?.focus();
        return;
      }
      if (password !== confirmPassword) {
        setError("Hai mật khẩu không khớp.");
        return;
      }
    }
    if ((mode === "verifyEmail" || mode === "reset") && code.length !== EMAIL_CODE_LENGTH) {
      setError("Nhập đủ 6 số của mã.");
      return;
    }
    if (mode === "newPassword") {
      if (password.length < NEW_PASSWORD_MIN) {
        setError(`Dùng ít nhất ${NEW_PASSWORD_MIN} ký tự.`);
        return;
      }
      if (password !== confirmPassword) {
        setError("Hai mật khẩu không khớp.");
        return;
      }
    }

    setPending(true);
    try {
      if (mode === "login") {
        await authRequest<AccountResponse>("login", { identifier: identifier.trim(), password });
        enterApp();
      } else if (mode === "signup") {
        const result = await authRequest<AccountResponse | { verificationRequired: true; email: string }>("signup", {
          username: username.trim(),
          email: email.trim(),
          password,
        });
        if ("account" in result) {
          enterApp();
          return;
        }
        // The code step uses the email just registered; the password is not kept.
        setIdentifier(result.email);
        setPassword("");
        setConfirmPassword("");
        setCode("");
        setResendAvailableAt(new Date(Date.now() + 60_000).toISOString());
        goTo("verifyEmail");
      } else if (mode === "verifyEmail") {
        await authRequest<AccountResponse>("signup/verify", { identifier: identifier.trim(), code });
        enterApp();
      } else if (mode === "forgot") {
        await requestRecoveryCode();
        setCode("");
        goTo("reset");
      } else if (mode === "reset") {
        // The code is checked now; only a right one moves on to the new password.
        const result = await authRequest<{ resetTicket: string }>("password/verify-code", {
          identifier: identifier.trim(),
          code,
        });
        setResetTicket(result.resetTicket);
        setPassword("");
        setConfirmPassword("");
        goTo("newPassword");
      } else {
        await authRequest<AccountResponse>("password/reset", { resetTicket, newPassword: password });
        enterApp();
      }
    } catch (submitError) {
      const failure = errorCode(submitError);
      if (mode === "verifyEmail" || mode === "reset") setCode("");
      if (mode === "login" && failure === "EMAIL_NOT_CONFIRMED") {
        // Not confirmed yet: open the code step, where a new code can be requested.
        setPassword("");
        setCode("");
        setResendAvailableAt(null);
        goTo("verifyEmail");
      }
      if (mode === "newPassword" && failure === "RESET_TICKET_INVALID") {
        // The ten minutes ran out: back to the code step for a fresh one.
        setResetTicket(null);
        setCode("");
        goTo("reset");
      }
      setError(errorMessage(submitError));
    } finally {
      setPending(false);
    }
  }

  const copy = COPY[mode];
  const showTabs = !inFlow(mode) && config.registrationEnabled;
  const showGoogle = config.configured && config.googleEnabled && !inFlow(mode);
  const busy = pending || leaving;

  return (
    <main className="flex min-h-dvh flex-1 items-center justify-center px-4 py-8">
      <div className="w-full max-w-[25rem] animate-page-in">
        <div className="mb-5 flex items-center justify-center gap-2.5 text-ink">
          <LogoMark className="size-8" />
          <span className="display text-xl">Hallery</span>
        </div>

        <section className="panel p-6 shadow-pop sm:p-7" aria-labelledby="auth-title">
          {!config.configured && (
            <div className="notice mb-5">
              <p className="font-medium">Cần cấu hình dịch vụ tài khoản</p>
              <p className="mt-1 text-xs">
                Đặt SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY và SUPABASE_SECRET_KEY trên server rồi chạy migration — xem
                docs/AUTH_SETUP.md.
              </p>
            </div>
          )}

          {inFlow(mode) && (
            <button type="button" onClick={() => switchMode("login")} className="btn btn-ghost btn-sm -ml-3 mb-3 text-muted">
              <Icon name="arrow-left" />
              Quay lại đăng nhập
            </button>
          )}

          {/* Keyed by the step: moving between sign-in, sign-up and the code steps swaps the
              heading in, so the change of step is seen rather than only read. */}
          <div key={mode} className="animate-swap-in">
            <h1 id="auth-title" className="display text-2xl text-ink">
              {copy.title}
            </h1>
            <p className="mt-1.5 text-sm text-muted">{copy.description}</p>
          </div>

          {showTabs && (
            <div className="segmented mt-5 grid w-full grid-cols-2" role="group" aria-label="Đăng nhập hoặc tạo tài khoản">
              {(["login", "signup"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => switchMode(value)}
                  className="justify-center"
                >
                  {value === "login" ? "Đăng nhập" : "Tạo tài khoản"}
                </button>
              ))}
            </div>
          )}

          {showGoogle && (
            <div className="mt-5">
              <a
                href={`/api/auth/google/start?next=${encodeURIComponent(next)}`}
                onClick={() => setLeaving(true)}
                aria-disabled={busy}
                className={`btn btn-secondary h-10 w-full ${busy ? "pointer-events-none opacity-45" : ""}`}
              >
                <GoogleMark />
                Tiếp tục với Google
              </a>
              <div className="mt-5 flex items-center gap-3" aria-hidden="true">
                <span className="h-px flex-1 bg-line" />
                <span className="text-xs text-faint">hoặc</span>
                <span className="h-px flex-1 bg-line" />
              </div>
            </div>
          )}

          <form onSubmit={submit} noValidate aria-busy={busy} className={`flex flex-col gap-4 ${showGoogle ? "mt-5" : "mt-6"}`}>
            {mode === "signup" ? (
              <>
                <div>
                  <label className="field-label" htmlFor="auth-username">
                    Tên đăng nhập
                  </label>
                  <input
                    ref={firstFieldRef}
                    id="auth-username"
                    name="username"
                    autoComplete="username"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    maxLength={32}
                    aria-describedby="auth-username-hint"
                    className="input"
                  />
                  <span id="auth-username-hint" className="field-hint">
                    3–32 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới.
                  </span>
                </div>
                <div>
                  <label className="field-label" htmlFor="auth-email">
                    Email
                  </label>
                  <input
                    id="auth-email"
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    className="input"
                  />
                </div>
              </>
            ) : (
              <div>
                <label className="field-label" htmlFor="auth-identifier">
                  Tên đăng nhập hoặc email
                </label>
                <input
                  ref={firstFieldRef}
                  id="auth-identifier"
                  name="identifier"
                  autoComplete="username"
                  autoFocus={mode === "login"}
                  value={identifier}
                  readOnly={mode === "verifyEmail" || mode === "reset" || mode === "newPassword"}
                  onChange={(event) => setIdentifier(event.target.value)}
                  className="input read-only:bg-subtle read-only:text-ink-soft"
                />
              </div>
            )}

            {mode === "verifyEmail" && (
              <EmailCodeField
                id="signup-code"
                inputRef={stepFieldRef}
                value={code}
                disabled={busy}
                onChange={(value) => {
                  setCode(value);
                  setError(null);
                }}
                resendAvailableAt={resendAvailableAt}
                onResend={resendSignup}
              />
            )}

            {mode === "reset" && (
              <EmailCodeField
                id="recovery-code"
                inputRef={stepFieldRef}
                value={code}
                disabled={busy}
                onChange={(value) => {
                  setCode(value);
                  setError(null);
                }}
                resendAvailableAt={resendAvailableAt}
                onResend={async () => {
                  setError(null);
                  try {
                    await requestRecoveryCode();
                  } catch (resendError) {
                    setError(errorMessage(resendError));
                  }
                }}
              />
            )}

            {(mode === "login" || mode === "signup" || mode === "newPassword") && (
              <div>
                <PasswordField
                  id="auth-password"
                  label={mode === "newPassword" ? "Mật khẩu mới" : "Mật khẩu"}
                  value={password}
                  onChange={setPassword}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  inputRef={mode === "newPassword" ? stepFieldRef : undefined}
                  visible={showPassword}
                  onToggleVisible={() => setShowPassword((value) => !value)}
                  hint={mode === "newPassword" ? `Dùng ít nhất ${NEW_PASSWORD_MIN} ký tự.` : undefined}
                />
                {mode === "login" && (
                  <div className="mt-1 flex justify-end">
                    <button type="button" onClick={() => switchMode("forgot")} className="btn btn-ghost btn-sm text-brand-ink">
                      Quên mật khẩu?
                    </button>
                  </div>
                )}
              </div>
            )}

            {(mode === "signup" || mode === "newPassword") && (
              <PasswordField
                id="auth-confirm-password"
                label="Nhập lại mật khẩu"
                value={confirmPassword}
                onChange={setConfirmPassword}
                autoComplete="new-password"
                visible={showPassword}
                onToggleVisible={() => setShowPassword((value) => !value)}
                hint={mode === "signup" ? "Hallery sẽ gửi mã 6 số tới email để xác nhận tài khoản." : undefined}
              />
            )}

            <FormMessage>{error}</FormMessage>

            <button type="submit" disabled={busy} className="btn btn-primary h-10 w-full">
              {busy ? <Icon name="refresh" className="animate-spin" /> : <Icon name="arrow-left" className="rotate-180" />}
              {copy.submit}
            </button>
          </form>

          {!config.registrationEnabled && mode === "login" && (
            <p className="mt-4 text-center text-xs text-faint">Hiện chưa mở đăng ký tài khoản mới.</p>
          )}
        </section>
      </div>
    </main>
  );
}
