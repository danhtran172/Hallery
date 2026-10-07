import { NextResponse, type NextRequest } from "next/server";
import { isAuthConfigured } from "@/lib/auth/config";
import { ACCESS_COOKIE, REFRESH_COOKIE, isHttps, sessionCookieOptions } from "@/lib/auth/cookies";
import { refreshTokens, type GoTrueTokens } from "@/lib/auth/gotrue";
import { secondsLeft, verifyAccessToken } from "@/lib/auth/jwt";

/**
 * The front door. Every request needs a signed-in session: pages, Server Actions, and the
 * /api routes that serve covers. An access token about to run out is traded for a new one
 * here, so the pages behind never see an expired session.
 *
 * Optimistic by design (Next's own advice): this proves who is asking, not what they may
 * touch. Locked accounts, unfinished onboarding and data ownership are checked again on the
 * server by `getSession`, `requireAccount` and `lib/auth/access`.
 */

/** Refresh a little early so a page render never straddles the expiry. */
const REFRESH_MARGIN_SECONDS = 60;

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  // The sign-in page and its endpoints are open; they still get a refreshed session.
  const isPublic = path === "/login" || path.startsWith("/api/auth/");

  if (!isAuthConfigured()) {
    if (isPublic) return NextResponse.next();
    return refuse(request, "Hallery chưa được cấu hình dịch vụ tài khoản.", 503);
  }

  const access = request.cookies.get(ACCESS_COOKIE)?.value;
  const refresh = request.cookies.get(REFRESH_COOKIE)?.value;

  let claims = await verifyAccessToken(access);
  let refreshed: GoTrueTokens | null = null;
  if (refresh && (!claims || secondsLeft(access!) < REFRESH_MARGIN_SECONDS)) {
    try {
      refreshed = await refreshTokens(refresh);
      claims = (await verifyAccessToken(refreshed.access_token)) ?? claims;
    } catch {
      // Revoked or already rotated elsewhere: an access token still valid for a moment
      // keeps this request going; otherwise the visitor signs in again.
      refreshed = null;
    }
  }

  if (!claims) {
    if (isPublic) return withClearedSession(request, NextResponse.next(), Boolean(access || refresh));
    return withClearedSession(request, refuse(request, "Cần đăng nhập", 401), Boolean(access || refresh));
  }

  if (!refreshed) return NextResponse.next();

  // Hand the new token to this request's handlers, and store both for the browser.
  request.cookies.set(ACCESS_COOKIE, refreshed.access_token);
  request.cookies.set(REFRESH_COOKIE, refreshed.refresh_token);
  const response = NextResponse.next({ request: { headers: request.headers } });
  const options = sessionCookieOptions(isHttps(request));
  response.cookies.set(ACCESS_COOKIE, refreshed.access_token, options);
  response.cookies.set(REFRESH_COOKIE, refreshed.refresh_token, options);
  return response;
}

/** A page load goes to the sign-in page; a fetch (Server Action, RSC, /api) cannot follow one. */
function refuse(request: NextRequest, message: string, status: number) {
  const isPageLoad =
    request.method === "GET" &&
    request.headers.get("sec-fetch-dest") !== "empty" &&
    !request.headers.has("rsc") &&
    !request.nextUrl.pathname.startsWith("/api/");
  if (!isPageLoad) return new NextResponse(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

  const login = new URL("/login", request.url);
  const next = request.nextUrl.pathname + request.nextUrl.search;
  if (next !== "/") login.searchParams.set("next", next);
  return NextResponse.redirect(login);
}

function withClearedSession(request: NextRequest, response: NextResponse, hadCookies: boolean) {
  if (!hadCookies) return response;
  const options = sessionCookieOptions(isHttps(request), 0);
  response.cookies.set(ACCESS_COOKIE, "", options);
  response.cookies.set(REFRESH_COOKIE, "", options);
  return response;
}

export const config = {
  matcher: [
    // Everything except Next's static files and what a phone fetches without cookies to
    // install the app (manifest, icons, worker, offline page).
    "/((?!_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|apple-icon\\.png|icons/|sw\\.js|offline\\.html).*)",
  ],
};
