import { createHash } from "node:crypto";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import type { Account } from "@/lib/auth/account-types";
import { accountFor } from "@/lib/auth/accounts";
import { isAuthConfigured } from "@/lib/auth/config";
import {
  ACCESS_COOKIE,
  LEGACY_PASSWORD_COOKIE,
  REFRESH_COOKIE,
  isHttps,
  sessionCookieOptions,
} from "@/lib/auth/cookies";
import { authErrors } from "@/lib/auth/errors";
import type { GoTrueTokens } from "@/lib/auth/gotrue";
import { verifyAccessToken } from "@/lib/auth/jwt";

/**
 * Who is asking, for Server Components, Server Actions and route handlers.
 *
 * The proxy has already refreshed an expiring token, so this only verifies the access
 * token and reads the profile — once per request (React `cache`). The profile is read every
 * time, not trusted from the token, so a locked account stops at its very next request.
 */

export type CurrentSession = { account: Account; accessToken: string; sessionId: string };

export const getSession = cache(async (): Promise<CurrentSession | null> => {
  if (!isAuthConfigured()) return null;
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  const claims = await verifyAccessToken(token);
  if (!claims || !token) return null;

  let account: Account;
  try {
    account = await accountFor(claims.sub, claims.email);
  } catch (error) {
    console.warn("Signed-in user has no usable profile", error);
    return null;
  }
  if (account.status !== "active") return null;
  if (account.role === "admin") await claimLegacyWorkspaces(account.id);

  return {
    account,
    accessToken: token,
    sessionId: claims.sessionId ?? createHash("sha256").update(token).digest("hex"),
  };
});

/**
 * The signed-in account that may use galleries: signed in, with a username, and past the
 * bootstrap password. Anything short of that is sent where it can be finished — the login
 * page, or the home page, where the app shell shows the step still owed.
 */
export async function requireAccount(): Promise<Account> {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.account.onboarding !== "complete" || session.account.mustChangePassword) redirect("/");
  return session.account;
}

/** For route handlers that answer JSON: the same checks, as an error instead of a redirect. */
export async function sessionForApi(options: { allowOnboarding?: boolean } = {}): Promise<CurrentSession> {
  const session = await getSession();
  if (!session) throw authErrors.authRequired();
  if (!options.allowOnboarding) {
    if (session.account.onboarding !== "complete") throw authErrors.usernameRequired();
    if (session.account.mustChangePassword) throw authErrors.passwordChangeRequired();
  }
  return session;
}

/**
 * Rows from before accounts (copied from the old single-user dev.db) have no owner. The
 * first administrator to sign in takes them, as QuestLog's admin claims legacy games.
 * Checked once per server instance.
 */
let legacyClaimed = false;
async function claimLegacyWorkspaces(userId: string) {
  if (legacyClaimed) return;
  try {
    const { count } = await db.workspace.updateMany({ where: { ownerId: null }, data: { ownerId: userId } });
    if (count) console.info(`Gave ${count} ownerless workspace(s) to administrator ${userId}.`);
    legacyClaimed = true;
  } catch (error) {
    console.warn("Could not claim ownerless workspaces", error);
  }
}

export async function storeSession(request: Request, tokens: GoTrueTokens) {
  const jar = await cookies();
  const options = sessionCookieOptions(isHttps(request));
  jar.set(ACCESS_COOKIE, tokens.access_token, options);
  jar.set(REFRESH_COOKIE, tokens.refresh_token, options);
  jar.delete(LEGACY_PASSWORD_COOKIE);
}

export async function clearSession(request: Request) {
  const jar = await cookies();
  const options = sessionCookieOptions(isHttps(request), 0);
  jar.set(ACCESS_COOKIE, "", options);
  jar.set(REFRESH_COOKIE, "", options);
}
