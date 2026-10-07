/**
 * The session lives in two HttpOnly cookies: Supabase's short-lived access token, and the
 * refresh token the proxy trades for a new one when it runs out. Neither is readable by
 * page scripts. Free of server-only imports so the proxy can share it.
 */

export const ACCESS_COOKIE = "hallery-session";
export const REFRESH_COOKIE = "hallery-refresh";
/** The cookies outlive the access token; the proxy refreshes it, which restarts the 30 days. */
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30;
/** The password cookie from before accounts. Cleared on sign-in so it stops riding along. */
export const LEGACY_PASSWORD_COOKIE = "hallery-auth";

export type CookieOptions = {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: "/";
  maxAge: number;
};

export function sessionCookieOptions(secure: boolean, maxAge = SESSION_MAX_AGE): CookieOptions {
  return { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge };
}

export function isHttps(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  return (forwarded ?? new URL(request.url).protocol.replace(":", "")) === "https";
}
