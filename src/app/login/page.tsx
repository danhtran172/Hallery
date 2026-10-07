import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthScreen } from "@/components/auth/auth-screen";
import { publicAuthConfig } from "@/lib/auth/config";
import { authErrors } from "@/lib/auth/errors";
import { getSession } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Đăng nhập", robots: { index: false } };

/** Only a path on this site: never `//elsewhere` or a full URL handed in by a link. */
function safeNext(value: string | string[] | undefined): string {
  const next = typeof value === "string" ? value : "";
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") && !next.startsWith("/login") ? next : "/";
}

/** Codes the Google steps send back in the URL, shown with the same wording as the API's. */
const URL_ERRORS: Record<string, () => Error> = {
  OAUTH_FLOW_EXPIRED: authErrors.oauthExpired,
  OAUTH_CANCELLED: authErrors.oauthCancelled,
  ACCOUNT_LOCKED: authErrors.locked,
  REGISTRATION_DISABLED: authErrors.registrationDisabled,
  GOOGLE_DISABLED: authErrors.googleDisabled,
  AUTH_NOT_CONFIGURED: authErrors.notConfigured,
  PROFILE_MISSING: authErrors.profileMissing,
  RATE_LIMITED: authErrors.rateLimited,
};

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const next = safeNext(params.next);
  if (await getSession()) redirect(next);

  const code = typeof params.error === "string" ? params.error : null;
  const initialError = code ? (URL_ERRORS[code]?.().message ?? "Đăng nhập chưa hoàn tất. Hãy thử lại.") : null;

  return <AuthScreen config={publicAuthConfig()} next={next} initialError={initialError} />;
}
