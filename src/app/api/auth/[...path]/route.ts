import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import {
  NEW_PASSWORD_MIN,
  SIGNUP_PASSWORD_MIN,
  USERNAME_PATTERN,
  isEmailCode,
} from "@/lib/auth/account-types";
import {
  GOOGLE_FLOW_MS,
  changeEmail,
  changePassword,
  changeUsername,
  claimUsername,
  completeGoogleSignIn,
  completePasswordReset,
  googleAuthorizeUrl,
  login,
  resendSignupCode,
  sendReauthCode,
  sendRecoveryCode,
  signup,
  verifyReauthCode,
  verifyRecoveryCode,
  verifySignupCode,
  type SignedIn,
} from "@/lib/auth/accounts";
import { isAuthConfigured, isGoogleReady, publicAuthConfig } from "@/lib/auth/config";
import { isHttps } from "@/lib/auth/cookies";
import { AuthError, authErrorResponse, authErrors } from "@/lib/auth/errors";
import { revokeSession } from "@/lib/auth/gotrue";
import { clearSession, getSession, sessionForApi, storeSession, type CurrentSession } from "@/lib/auth/session";
import {
  REAUTH_TICKET_MS,
  RESET_TICKET_MS,
  clientIp,
  issueTicket,
  randomToken,
  releaseTicket,
  reserveTicket,
  withinRateLimit,
  type TicketEntry,
} from "@/lib/auth/throttle";

/**
 * Hallery's account endpoints — QuestLog's /api/auth contract, minus the desktop-only
 * guest mode. Sessions travel in HttpOnly cookies rather than a bearer token held by the
 * page, so a successful sign-in answers `{ account }` and never shows a token to scripts.
 * Every endpoint is rate limited per IP (10 a minute, QuestLog's "auth" policy).
 */

type Body = Record<string, unknown>;
type Handler = (request: NextRequest, body: Body) => Promise<Response>;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const noStore = { "Cache-Control": "no-store" };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: noStore });

/** The safe place to go after signing in: a path on this site, never `//elsewhere`. */
function safeNext(value: string | null | undefined): string {
  const next = value ?? "";
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") && !next.startsWith("/login") ? next : "/";
}

async function signedIn(request: NextRequest, result: SignedIn) {
  await storeSession(request, result.tokens);
  return json({ account: result.account });
}

/** Runs a change the user proved with an emailed code moments ago (QuestLog's WithReauthTicket). */
async function withReauthTicket(session: CurrentSession, ticket: string, operation: () => Promise<Response>) {
  if (!ticket) throw authErrors.reauthRequired();
  const reservation = await reserveTicket("reauth", ticket, { userId: session.account.id, sessionId: session.sessionId });
  if (!reservation) throw authErrors.reauthInvalid();
  return releasingOnUserError(reservation, operation);
}

/** A failure the user can fix (a taken username, say) gives the ticket back for another try. */
async function releasingOnUserError(reservation: TicketEntry, operation: () => Promise<Response>) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof AuthError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 423) {
      await releaseTicket(reservation);
    }
    throw error;
  }
}

/**
 * A 303 built by hand: Response.redirect's headers are immutable, and the session and
 * Google-flow cookies set through `cookies()` have to ride on this response.
 */
function seeOther(location: string) {
  return new Response(null, { status: 303, headers: { Location: location, ...noStore, "Referrer-Policy": "no-referrer" } });
}

function cooldownResponse(resendAvailableAt: Date) {
  return authErrorResponse(authErrors.resendCooldown(resendAvailableAt));
}

/* ---------------------------------------------------------------- GET */

const GOOGLE_FLOW_COOKIE = "hallery-oauth";

const getRoutes: Record<string, Handler> = {
  config: async () => json(publicAuthConfig()),

  me: async () => json({ account: (await sessionForApi({ allowOnboarding: true })).account }),

  // A plain link, not a popup: on a phone (and in the installed app) a full redirect is
  // the flow that works. The PKCE verifier stays in an HttpOnly cookie, never in the page.
  "google/start": async (request) => {
    if (!isAuthConfigured()) throw authErrors.notConfigured();
    if (!isGoogleReady()) throw authErrors.googleDisabled();
    const state = randomToken();
    const verifier = randomToken();
    const next = safeNext(request.nextUrl.searchParams.get("next"));
    const flow = Buffer.from(JSON.stringify({ state, verifier, next, expiresAt: Date.now() + GOOGLE_FLOW_MS })).toString("base64url");
    (await cookies()).set(GOOGLE_FLOW_COOKIE, flow, {
      httpOnly: true,
      secure: isHttps(request),
      sameSite: "lax",
      path: "/api/auth/google",
      maxAge: GOOGLE_FLOW_MS / 1000,
    });
    return seeOther(googleAuthorizeUrl(state, verifier));
  },

  // Exchanges the code only when the state matches the flow this browser started.
  "google/callback": async (request) => {
    const jar = await cookies();
    const raw = jar.get(GOOGLE_FLOW_COOKIE)?.value;
    jar.delete({ name: GOOGLE_FLOW_COOKIE, path: "/api/auth/google" });
    const params = request.nextUrl.searchParams;
    const back = (code: string) => seeOther(`/login?error=${code}`);

    let flow: { state?: string; verifier?: string; next?: string; expiresAt?: number } = {};
    try {
      flow = raw ? JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) : {};
    } catch {
      flow = {};
    }
    if (!flow.state || !flow.verifier || !flow.expiresAt || flow.expiresAt < Date.now()) return back("OAUTH_FLOW_EXPIRED");
    if (params.get("state") !== flow.state || params.get("error") || !params.get("code")) return back("OAUTH_CANCELLED");

    try {
      const result = await completeGoogleSignIn(params.get("code")!, flow.verifier);
      await storeSession(request, result.tokens);
      // A new Google account still owes a username; the app shell asks for it on "/".
      return seeOther(result.account.onboarding === "complete" ? safeNext(flow.next) : "/");
    } catch (error) {
      if (!(error instanceof AuthError)) console.error("Google sign-in failed", error);
      return back(error instanceof AuthError ? error.code : "AUTH_PROVIDER_ERROR");
    }
  },
};

/* ---------------------------------------------------------------- POST */

const postRoutes: Record<string, Handler> = {
  login: async (request, body) => {
    const identifier = text(body.identifier).trim();
    const password = text(body.password);
    if (!identifier || !password) throw new AuthError(400, "LOGIN_FIELDS_REQUIRED", "Nhập tên đăng nhập/email và mật khẩu.");
    return signedIn(request, await login(identifier, password));
  },

  signup: async (request, body) => {
    const username = text(body.username).trim();
    const email = text(body.email).trim();
    const password = text(body.password);
    if (!USERNAME_PATTERN.test(username)) throw authErrors.invalidUsername();
    if (!email.includes("@") || password.length < SIGNUP_PASSWORD_MIN) {
      throw new AuthError(400, "INVALID_SIGNUP", `Nhập email hợp lệ và mật khẩu có ít nhất ${SIGNUP_PASSWORD_MIN} ký tự.`);
    }
    const result = await signup(username, email, password);
    if (result.signedIn) return signedIn(request, result.signedIn);
    return json({ verificationRequired: true, email: result.email });
  },

  "signup/resend": async (_request, body) => {
    const identifier = text(body.identifier).trim();
    if (!identifier) throw new AuthError(400, "IDENTIFIER_REQUIRED", "Nhập tên đăng nhập hoặc email.");
    const { sent, resendAvailableAt } = await resendSignupCode(identifier);
    if (!sent) return cooldownResponse(resendAvailableAt);
    return json({ sent: true, resendAvailableAt: resendAvailableAt.toISOString() }, 202);
  },

  "signup/verify": async (request, body) => {
    const identifier = text(body.identifier).trim();
    const code = text(body.code).trim();
    if (!identifier || !isEmailCode(code)) throw authErrors.codeInvalid();
    return signedIn(request, await verifySignupCode(identifier, code));
  },

  /*
   * A new password needs a reauth ticket (an emailed code). The one exception: the
   * bootstrap administrator's forced first change uses the current password — decided
   * here, not by the client.
   */
  "change-password": async (request, body) => {
    const newPassword = text(body.newPassword);
    const currentPassword = text(body.currentPassword);
    if (newPassword.length < NEW_PASSWORD_MIN) throw authErrors.passwordPolicy();
    const session = await sessionForApi({ allowOnboarding: true });

    if (session.account.mustChangePassword && currentPassword) {
      if (currentPassword === newPassword) throw new AuthError(400, "PASSWORD_UNCHANGED", "Hãy chọn một mật khẩu khác.");
      return signedIn(request, await changePassword(session.account, newPassword, currentPassword));
    }
    return withReauthTicket(session, text(body.reauthTicket), async () =>
      signedIn(request, await changePassword(session.account, newPassword, null)),
    );
  },

  "account/username": async (_request, body) => {
    const username = text(body.username).trim();
    if (!USERNAME_PATTERN.test(username)) throw authErrors.invalidUsername();
    const session = await sessionForApi();
    return withReauthTicket(session, text(body.reauthTicket), async () =>
      json({ account: await changeUsername(session.account, username) }),
    );
  },

  "account/email-change": async (_request, body) => {
    const email = text(body.email).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AuthError(400, "INVALID_EMAIL", "Nhập địa chỉ email hợp lệ.");
    const session = await sessionForApi();
    if (session.account.email.toLowerCase() === email.toLowerCase()) {
      throw new AuthError(400, "EMAIL_UNCHANGED", "Hãy nhập một email khác.");
    }
    return withReauthTicket(session, text(body.reauthTicket), async () =>
      json(await changeEmail(session.account, session.accessToken, email)),
    );
  },

  "account/username-claim": async (_request, body) => {
    const username = text(body.username).trim();
    if (!USERNAME_PATTERN.test(username)) throw authErrors.invalidUsername();
    const session = await sessionForApi({ allowOnboarding: true });
    return json({ account: await claimUsername(session.account, username) });
  },

  "password/forgot": async (_request, body) => {
    const identifier = text(body.identifier).trim();
    if (!identifier) throw new AuthError(400, "IDENTIFIER_REQUIRED", "Nhập tên đăng nhập hoặc email.");
    await sendRecoveryCode(identifier);
    return json({ sent: true }, 202);
  },

  // Step 2: check the code now; a right one earns a ticket for the new-password step,
  // because Supabase consumes the code on verify.
  "password/verify-code": async (_request, body) => {
    const identifier = text(body.identifier).trim();
    const code = text(body.code).trim();
    if (!identifier || !isEmailCode(code)) throw authErrors.codeInvalid();
    const { userId, email } = await verifyRecoveryCode(identifier, code);
    const { ticket, expiresAt } = await issueTicket("reset", { userId, email }, RESET_TICKET_MS);
    return json({ resetTicket: ticket, expiresAt: expiresAt.toISOString() });
  },

  // Step 3: the new password, with the one-use, ten-minute reset ticket.
  "password/reset": async (request, body) => {
    const newPassword = text(body.newPassword);
    if (newPassword.length < NEW_PASSWORD_MIN) throw authErrors.passwordPolicy();
    const reservation = await reserveTicket("reset", text(body.resetTicket));
    if (!reservation?.email) throw authErrors.resetTicketInvalid();
    return releasingOnUserError(reservation, async () =>
      signedIn(request, await completePasswordReset(reservation.userId, reservation.email!, newPassword)),
    );
  },

  "reauth/email": async () => {
    const session = await sessionForApi({ allowOnboarding: true });
    const { sent, resendAvailableAt } = await sendReauthCode(session.account);
    if (!sent) return cooldownResponse(resendAvailableAt);
    return json({ sent: true, resendAvailableAt: resendAvailableAt.toISOString() }, 202);
  },

  "reauth/verify": async (_request, body) => {
    const code = text(body.code).trim();
    if (!isEmailCode(code)) throw authErrors.codeInvalid();
    const session = await sessionForApi({ allowOnboarding: true });
    await verifyReauthCode(session.account, code);
    const { ticket, expiresAt } = await issueTicket(
      "reauth",
      { userId: session.account.id, sessionId: session.sessionId },
      REAUTH_TICKET_MS,
    );
    return json({ reauthTicket: ticket, expiresAt: expiresAt.toISOString() });
  },

  // Only this device: signing out everywhere would cut the phone off mid-session too.
  logout: async (request) => {
    const session = await getSession();
    if (session) await revokeSession(session.accessToken, "local");
    await clearSession(request);
    return new Response(null, { status: 204, headers: noStore });
  },
};

/* ---------------------------------------------------------------- dispatch */

async function dispatch(request: NextRequest, ctx: RouteContext<"/api/auth/[...path]">, routes: Record<string, Handler>) {
  const { path } = await ctx.params;
  const handler = routes[path.join("/")];
  if (!handler) return json({ error: { code: "NOT_FOUND", message: "Không có endpoint này." } }, 404);

  try {
    // Another site may not drive these with the visitor's cookies.
    const site = request.headers.get("sec-fetch-site");
    if (request.method !== "GET" && site && site !== "same-origin") {
      throw new AuthError(403, "FORBIDDEN", "Yêu cầu không đến từ Hallery.");
    }
    if (path[0] !== "config" && !isAuthConfigured()) throw authErrors.notConfigured();
    if (path[0] !== "config" && path[0] !== "me" && !(await withinRateLimit(`ip:${clientIp(request)}`))) {
      throw authErrors.rateLimited();
    }

    let body: Body = {};
    if (request.method !== "GET") {
      const raw = await request.text();
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (parsed && typeof parsed === "object") body = parsed as Body;
        } catch {
          throw new AuthError(400, "INVALID_BODY", "Dữ liệu gửi lên không hợp lệ.");
        }
      }
    }
    return await handler(request, body);
  } catch (error) {
    // The Google steps are page loads, not fetches: send the visitor back to sign-in.
    if (path[0] === "google") {
      const code = error instanceof AuthError ? error.code : "AUTH_PROVIDER_ERROR";
      return seeOther(`/login?error=${code}`);
    }
    return authErrorResponse(error);
  }
}

export function GET(request: NextRequest, ctx: RouteContext<"/api/auth/[...path]">) {
  return dispatch(request, ctx, getRoutes);
}

export function POST(request: NextRequest, ctx: RouteContext<"/api/auth/[...path]">) {
  return dispatch(request, ctx, postRoutes);
}

/** QuestLog renames with PATCH; POST to the same path works too. */
export function PATCH(request: NextRequest, ctx: RouteContext<"/api/auth/[...path]">) {
  return dispatch(request, ctx, postRoutes);
}
