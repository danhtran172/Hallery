import { NextResponse, type NextRequest } from "next/server";
import { AUTH_COOKIE, appPassword, authToken, gateMisconfigured, sameToken } from "@/lib/auth-gate";

/**
 * Turns away every request without the password cookie: pages, Server Actions, and the
 * /api routes that serve covers. Without APP_PASSWORD the gate stays open on the owner's
 * own machine and shut on Vercel.
 */
export async function proxy(request: NextRequest) {
  if (gateMisconfigured()) {
    return new NextResponse("Hallery chưa được đặt APP_PASSWORD nên đang khoá.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const password = appPassword();
  if (!password) return NextResponse.next();

  const cookie = request.cookies.get(AUTH_COOKIE)?.value;
  if (cookie && sameToken(cookie, await authToken(password))) return NextResponse.next();

  // A fetch (Server Action, RSC, /api) cannot follow a login page; say no plainly.
  const isPageLoad = request.method === "GET" && request.headers.get("sec-fetch-dest") !== "empty"
    && !request.headers.has("rsc") && !request.nextUrl.pathname.startsWith("/api/");
  if (!isPageLoad) return new NextResponse("Cần đăng nhập", { status: 401 });

  const login = new URL("/login", request.url);
  login.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: [
    // Everything except the login page itself, Next's static files, and what a phone
    // fetches without cookies to install the app (manifest, icons, worker, offline page).
    "/((?!login|_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|apple-icon\\.png|icons/|sw\\.js|offline\\.html).*)",
  ],
};
