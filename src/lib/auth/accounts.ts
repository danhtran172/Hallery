import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import type { Profile } from "@/generated/prisma/client";
import type { Account } from "@/lib/auth/account-types";
import { authSettings } from "@/lib/auth/config";
import { AuthError, authErrors } from "@/lib/auth/errors";
import { call, callRaw, ensureConfigured, revokeSession, type GoTrueTokens, type GoTrueUser } from "@/lib/auth/gotrue";
import {
  RESEND_COOLDOWN_MS,
  attemptsExceeded,
  randomToken,
  recordFailure,
  recordSuccess,
  tryRecordSend,
} from "@/lib/auth/throttle";

/**
 * Hallery's account rules — a port of QuestLog's SupabaseAuthGateway. Supabase Auth owns
 * identities, passwords, sessions and the emailed codes; this module decides who may do
 * what, keeps `profiles` in step, and maps every provider answer onto a safe error.
 *
 * QuestLog reaches `profiles` through PostgREST; Hallery already holds a connection to the
 * same database, so profile reads and writes go through Prisma.
 */

export type SignedIn = { account: Account; tokens: GoTrueTokens };

/**
 * How long a password sign-up that never confirmed its email keeps its username and
 * email. After that the next sign-up (or rename, or Google claim) wanting either releases it.
 */
export const UNCONFIRMED_SIGNUP_HOLD_MS = 6 * 60 * 60_000;
/** How long a Google sign-in attempt stays open. */
export const GOOGLE_FLOW_MS = 10 * 60_000;

const normalizeUsername = (username: string) => username.trim().toLowerCase();
const signupKey = (email: string) => `signup:${email.trim().toLowerCase()}`;
const recoveryKey = (email: string) => `recover:${email.trim().toLowerCase()}`;
const reauthKey = (userId: string) => `reauth:${userId}`;

const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";

/* ---------------------------------------------------------------- profiles */

export function toAccount(profile: Profile, email: string, emailVerified = true): Account {
  return {
    id: profile.userId,
    username: profile.username,
    email,
    role: profile.role === "admin" ? "admin" : "user",
    status: profile.status === "active" ? "active" : "locked",
    emailVerified,
    mustChangePassword: profile.mustChangePassword,
    adminMfaRequired: profile.adminMfaRequired,
    onboarding: profile.onboardingState === "username_required" ? "usernameRequired" : "complete",
    hasPassword: profile.hasPassword,
  };
}

async function getProfile(userId: string): Promise<Profile> {
  const profile = await db.profile.findUnique({ where: { userId } });
  if (!profile) throw authErrors.profileMissing();
  return profile;
}

/**
 * Every request reads its account, and the profile is a round trip away. As QuestLog does
 * (its ValidationReuseWindow), an account read moments ago is reused for this long. The
 * window bounds how long a lock applied straight in the database keeps a session working;
 * changes made through this module forget the cached copy at once.
 */
const ACCOUNT_REUSE_MS = 30_000;
const MAX_CACHED_ACCOUNTS = 256;
const recentAccounts = new Map<string, { account: Account; until: number }>();

export function forgetAccount(userId: string) {
  recentAccounts.delete(userId);
}

/**
 * The account behind a user the provider just vouched for. Supabase keeps the current
 * email until a change is confirmed, so `profiles.email` follows whatever it reports.
 */
export async function accountFor(userId: string, email: string | null, emailVerified = true): Promise<Account> {
  const now = Date.now();
  const recent = recentAccounts.get(userId);
  if (recent && recent.until > now && (!email || recent.account.email.toLowerCase() === email.trim().toLowerCase())) {
    return recent.account;
  }

  const profile = await getProfile(userId);
  const effective = email?.trim() || profile.email;
  if (profile.email.toLowerCase() !== effective.toLowerCase()) {
    await db.profile.update({ where: { userId }, data: { email: effective } }).catch((error) => {
      console.warn("Profile email could not be synchronised", error);
    });
  }
  const account = toAccount(profile, effective, emailVerified);
  if (recentAccounts.size >= MAX_CACHED_ACCOUNTS) {
    for (const [key, entry] of recentAccounts) if (entry.until <= now) recentAccounts.delete(key);
    if (recentAccounts.size >= MAX_CACHED_ACCOUNTS) recentAccounts.clear();
  }
  recentAccounts.set(userId, { account, until: now + ACCOUNT_REUSE_MS });
  return account;
}

const accountForUser = (user: GoTrueUser) => accountFor(user.id, user.email, Boolean(user.email_confirmed_at));

/**
 * Records an account event. A failed write is logged but never undoes an authentication
 * step that already happened at the provider.
 */
async function writeAudit(subjectUserId: string | null, eventType: string, succeeded: boolean, subjectEmail?: string) {
  try {
    const userId = subjectUserId ?? (subjectEmail ? (await profileByEmail(subjectEmail))?.userId ?? null : null);
    await db.accountAuditEvent.create({
      data: { actorUserId: userId, subjectUserId: userId, eventType, succeeded },
    });
  } catch (error) {
    console.warn(`Account audit event ${eventType} was not recorded`, error);
  }
}

function profileByEmail(email: string) {
  return db.profile.findFirst({ where: { email: { equals: email.trim(), mode: "insensitive" } } });
}

/** Username or email → the account's email, or null when nothing matches. */
async function resolveEmail(identifier: string): Promise<string | null> {
  const trimmed = identifier.trim();
  if (trimmed.includes("@")) return (await profileByEmail(trimmed))?.email ?? null;
  const profile = await db.profile.findUnique({ where: { normalizedUsername: normalizeUsername(trimmed) } });
  return profile?.email ?? null;
}

/**
 * True when another account holds the value. Used by sign-up, username/email changes and
 * the Google claim, so a sign-up that expired unconfirmed is deleted here instead of
 * blocking anyone.
 */
async function isHeld(where: { normalizedUsername: string } | { email: string }, excludedUserId?: string): Promise<boolean> {
  const holder = await db.profile.findFirst({
    where: {
      ...("email" in where ? { email: { equals: where.email.trim(), mode: "insensitive" as const } } : where),
      ...(excludedUserId ? { NOT: { userId: excludedUserId } } : {}),
    },
    select: { userId: true },
  });
  return Boolean(holder) && !(await tryReleaseExpiredSignup(holder!.userId));
}

async function tryReleaseExpiredSignup(userId: string): Promise<boolean> {
  const { data: user } = await call<GoTrueUser>(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, { service: true });
  const createdAt = user.created_at ? Date.parse(user.created_at) : NaN;
  // Only a plain password sign-up that never proved its email: no Google identity, not
  // the bootstrap administrator, older than the hold.
  if (
    user.email_confirmed_at ||
    !Number.isFinite(createdAt) ||
    createdAt > Date.now() - UNCONFIRMED_SIGNUP_HOLD_MS ||
    user.identities?.some((identity) => identity.provider !== "email") ||
    (await getProfile(userId)).signupMethod !== "password"
  ) {
    return false;
  }
  // The profile goes with the user (on delete cascade); audit rows keep a null subject.
  await deleteUser(userId);
  await writeAudit(null, "unconfirmed_signup_released", true);
  return true;
}

const usernameExists = (username: string, excludedUserId?: string) =>
  isHeld({ normalizedUsername: normalizeUsername(username) }, excludedUserId);
const emailExists = (email: string, excludedUserId?: string) => isHeld({ email }, excludedUserId);

/* ---------------------------------------------------------------- provider helpers */

async function setPassword(userId: string, password: string) {
  // The admin API sets the password regardless of Supabase's "secure password change"
  // window; Hallery has already reauthenticated the user.
  await call(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: "PUT", body: { password }, service: true });
}

async function deleteUser(userId: string) {
  forgetAccount(userId);
  await call(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE", service: true });
}

async function passwordGrant(email: string, password: string): Promise<GoTrueTokens> {
  try {
    return (await call<GoTrueTokens>("/auth/v1/token?grant_type=password", { method: "POST", body: { email, password } })).data;
  } catch (error) {
    // The UI answers this by opening the sign-up code step.
    if (error instanceof AuthError && error.code.toLowerCase() === "email_not_confirmed") throw authErrors.emailNotConfirmed();
    throw error;
  }
}

async function verifyCode(type: "signup" | "recovery" | "email", email: string, code: string, throttleKey: string) {
  const result = await callRaw("/auth/v1/verify", { method: "POST", body: { type, email, token: code.trim() } });
  if (!result.ok && result.status >= 500) throw authErrors.providerFailure(result.status);
  if (!result.ok) {
    await recordFailure(throttleKey);
    throw authErrors.codeInvalid();
  }
  await recordSuccess(throttleKey);
  const tokens = result.json as GoTrueTokens | null;
  if (!tokens?.access_token) throw authErrors.providerFailure(502);
  return tokens;
}

/* ---------------------------------------------------------------- sign in / sign up */

export async function login(identifier: string, password: string): Promise<SignedIn> {
  ensureConfigured();
  const email = identifier.includes("@") ? identifier.trim() : await resolveEmail(identifier);
  if (!email) throw authErrors.invalidCredentials();

  const tokens = await passwordGrant(email, password);
  const account = await accountForUser(tokens.user);
  if (account.status !== "active") {
    await revokeSession(tokens.access_token);
    throw authErrors.locked();
  }
  return { account, tokens };
}

export async function signup(
  username: string,
  email: string,
  password: string,
): Promise<{ email: string; signedIn: SignedIn | null }> {
  ensureConfigured();
  if (!authSettings().registrationEnabled) throw authErrors.registrationDisabled();

  // Supabase answers a sign-up for an existing confirmed email with a fake success (no
  // error, no email), so the email is checked here first.
  if (await emailExists(email)) throw authErrors.emailTaken();
  if (await usernameExists(username)) throw authErrors.usernameTaken();

  let response: GoTrueTokens | GoTrueUser;
  try {
    response = (
      await call<GoTrueTokens | GoTrueUser>("/auth/v1/signup", {
        method: "POST",
        body: { email: email.trim(), password, data: { username: username.trim() } },
      })
    ).data;
  } catch (error) {
    if (error instanceof AuthError && error.status === 429) throw authErrors.emailRateLimited();
    throw error;
  }

  // Supabase just sent the first code; a resend waits out the usual cooldown.
  await tryRecordSend(signupKey(email));

  // With "Confirm email" switched off in Supabase the sign-up is already a session.
  if ("access_token" in response && response.access_token) {
    return { email: email.trim(), signedIn: { account: await accountForUser(response.user), tokens: response } };
  }
  return { email: email.trim(), signedIn: null };
}

/**
 * Sends the sign-up code again. Hallery confirms sign-ups with a 6-digit code, as QuestLog
 * does. Unknown or already-confirmed identifiers are silent.
 */
export async function resendSignupCode(identifier: string): Promise<{ sent: boolean; resendAvailableAt: Date }> {
  ensureConfigured();
  const email = await resolveEmail(identifier);
  if (!email) return { sent: true, resendAvailableAt: new Date(Date.now() + RESEND_COOLDOWN_MS) };

  const { allowed, nextAllowedAt } = await tryRecordSend(signupKey(email));
  if (!allowed) return { sent: false, resendAvailableAt: nextAllowedAt };

  const result = await callRaw("/auth/v1/resend", { method: "POST", body: { type: "signup", email } });
  if (result.status === 429) throw authErrors.emailRateLimited();
  if (result.status >= 500) throw authErrors.providerFailure(result.status);
  if (!result.ok) console.warn(`Supabase rejected a sign-up code resend with HTTP ${result.status}.`);
  return { sent: true, resendAvailableAt: nextAllowedAt };
}

/** Confirms the account's email with the emailed code and signs the user in. */
export async function verifySignupCode(identifier: string, code: string): Promise<SignedIn> {
  ensureConfigured();
  const email = await resolveEmail(identifier);
  const throttleKey = email ? signupKey(email) : `signup:unknown:${identifier.trim().toLowerCase()}`;
  if (await attemptsExceeded(throttleKey)) throw authErrors.attemptsExceeded();
  if (!email) {
    await recordFailure(throttleKey);
    throw authErrors.codeInvalid();
  }

  const tokens = await verifyCode("signup", email, code, throttleKey);
  const account = await accountForUser(tokens.user);
  if (account.status !== "active") {
    await revokeSession(tokens.access_token, "local");
    throw authErrors.locked();
  }
  await writeAudit(tokens.user.id, "email_verified", true);
  return { account, tokens };
}

/* ---------------------------------------------------------------- account changes */

/**
 * Sets a new password. The caller has already proven the user's identity: either a reauth
 * ticket, or `currentPassword` during the bootstrap administrator's forced first change.
 */
export async function changePassword(account: Account, newPassword: string, currentPassword: string | null): Promise<SignedIn> {
  ensureConfigured();
  if (currentPassword !== null) await passwordGrant(account.email, currentPassword);
  await setPassword(account.id, newPassword);
  await db.profile.update({ where: { userId: account.id }, data: { mustChangePassword: false, hasPassword: true } });
  forgetAccount(account.id);
  await writeAudit(account.id, account.hasPassword ? "password_changed" : "password_set", true);
  return login(account.email, newPassword);
}

export async function changeUsername(account: Account, username: string): Promise<Account> {
  ensureConfigured();
  const trimmed = username.trim();
  if (await usernameExists(trimmed, account.id)) throw authErrors.usernameTaken();
  try {
    await db.profile.update({
      where: { userId: account.id },
      data: { username: trimmed, normalizedUsername: normalizeUsername(trimmed) },
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw authErrors.usernameTaken();
    throw error;
  }
  forgetAccount(account.id);
  await writeAudit(account.id, "username_changed", true);
  return { ...account, username: trimmed };
}

export async function changeEmail(account: Account, accessToken: string, email: string): Promise<{ email: string }> {
  ensureConfigured();
  const trimmed = email.trim();
  if (await emailExists(trimmed, account.id)) throw authErrors.emailInUse();
  await call<GoTrueUser>("/auth/v1/user", { method: "PUT", bearer: accessToken, body: { email: trimmed } });
  await writeAudit(account.id, "email_change_requested", true);
  // Supabase keeps the current email active until its confirmation completes;
  // profiles.email follows once a token reports the new address.
  return { email: trimmed };
}

/**
 * Gives a Google account its first username. The update is filtered on onboarding_state,
 * so two concurrent claims cannot both succeed.
 */
export async function claimUsername(account: Account, username: string): Promise<Account> {
  ensureConfigured();
  if (account.onboarding !== "usernameRequired") throw authErrors.onboardingComplete();
  if (!authSettings().registrationEnabled) throw authErrors.registrationDisabled();

  const trimmed = username.trim();
  if (await usernameExists(trimmed, account.id)) throw authErrors.usernameTaken();
  let count: number;
  try {
    ({ count } = await db.profile.updateMany({
      where: { userId: account.id, onboardingState: "username_required" },
      data: { username: trimmed, normalizedUsername: normalizeUsername(trimmed), onboardingState: "complete" },
    }));
  } catch (error) {
    if (isUniqueViolation(error)) throw authErrors.usernameTaken();
    throw error;
  }
  if (count === 0) throw authErrors.onboardingComplete();
  forgetAccount(account.id);
  await writeAudit(account.id, "username_claimed", true);
  return { ...account, username: trimmed, onboarding: "complete" };
}

/* ---------------------------------------------------------------- Google */

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * Supabase does not echo a client state back, so Hallery's state travels inside
 * redirect_to; the allowlist entry therefore ends in a wildcard.
 */
export function googleAuthorizeUrl(state: string, verifier: string): string {
  const settings = authSettings();
  const redirectTo = `${settings.googleRedirectUrl}?state=${encodeURIComponent(state)}`;
  return (
    `${settings.url}/auth/v1/authorize?provider=google` +
    `&redirect_to=${encodeURIComponent(redirectTo)}` +
    `&code_challenge=${encodeURIComponent(pkceChallenge(verifier))}` +
    "&code_challenge_method=s256"
  );
}

/** Exchanges a Google authorization code and applies QuestLog's account lifecycle rules. */
export async function completeGoogleSignIn(authCode: string, codeVerifier: string): Promise<SignedIn> {
  ensureConfigured();
  const { data: tokens, providerNow } = await call<GoTrueTokens>("/auth/v1/token?grant_type=pkce", {
    method: "POST",
    body: { auth_code: authCode, code_verifier: codeVerifier },
  });
  const user = tokens.user;
  let profile = await getProfile(user.id);
  const identities = user.identities ?? [];
  const hasEmailIdentity = identities.some((identity) => identity.provider === "email");

  // Rule 1: locked accounts never receive a session.
  if (profile.status !== "active") {
    await revokeSession(tokens.access_token, "local");
    throw authErrors.locked();
  }

  // Rule 2: Supabase removed an unconfirmed password identity while linking Google.
  // Whoever chose that username never proved control of the email.
  if (profile.signupMethod === "password" && !hasEmailIdentity) {
    await setPassword(user.id, randomToken());
    await db.profile.update({
      where: { userId: user.id },
      data: {
        username: null,
        normalizedUsername: null,
        onboardingState: "username_required",
        signupMethod: "google",
        hasPassword: false,
        mustChangePassword: false,
      },
    });
    forgetAccount(user.id);
    await writeAudit(user.id, "unverified_profile_reclaimed", true);
    profile = await getProfile(user.id);
  }

  // Rule 3: an unfinished Google registration cannot continue while registration is closed.
  if (profile.onboardingState === "username_required" && !authSettings().registrationEnabled) {
    await revokeSession(tokens.access_token, "local");
    await deleteUser(user.id);
    throw authErrors.registrationDisabled();
  }

  // Rule 4: automatic linking to a verified account, measured against the provider clock.
  const google = identities.find((identity) => identity.provider === "google");
  const linkedAt = google?.created_at ? Date.parse(google.created_at) : NaN;
  if (hasEmailIdentity && Number.isFinite(linkedAt) && linkedAt >= providerNow.getTime() - GOOGLE_FLOW_MS) {
    await writeAudit(user.id, "google_identity_linked", true);
  }

  await writeAudit(user.id, "google_sign_in", true);
  return { account: await accountForUser(user), tokens };
}

/* ---------------------------------------------------------------- forgot password */

/** Sends a password-recovery code. A cooldown is silent; an unknown account is not. */
export async function sendRecoveryCode(identifier: string): Promise<void> {
  ensureConfigured();
  const email = await resolveEmail(identifier);
  // QuestLog's product decision (2026-10-04): say when no account matches rather than
  // pretend a code was sent. The per-IP limit slows enumeration.
  if (!email) throw authErrors.accountNotFound();
  if (!(await tryRecordSend(recoveryKey(email))).allowed) return;

  const result = await callRaw("/auth/v1/recover", { method: "POST", body: { email } });
  if (result.status >= 500) throw authErrors.providerFailure(result.status);
  await writeAudit(null, "password_reset_requested", result.ok, email);
  if (!result.ok) console.warn(`Supabase rejected a password recovery request with HTTP ${result.status}.`);
  // Supabase's email quota is project-wide and tiny with its built-in sender. Saying
  // "code sent" while nothing was sent leaves the user waiting, so this one is reported.
  if (result.status === 429) throw authErrors.emailRateLimited();
}

/**
 * Checks a recovery code. Supabase consumes the code here, so the caller carries the
 * account to `completePasswordReset` in a short-lived reset ticket.
 */
export async function verifyRecoveryCode(identifier: string, code: string): Promise<{ userId: string; email: string }> {
  ensureConfigured();
  const email = await resolveEmail(identifier);
  const throttleKey = email ? recoveryKey(email) : `recover:unknown:${identifier.trim().toLowerCase()}`;
  if (await attemptsExceeded(throttleKey)) throw authErrors.attemptsExceeded();
  if (!email) {
    await recordFailure(throttleKey);
    throw authErrors.codeInvalid();
  }

  const tokens = await verifyCode("recovery", email, code, throttleKey);
  // The recovery session is not needed: the password is set through the admin API.
  await revokeSession(tokens.access_token, "local");
  if ((await getProfile(tokens.user.id)).status !== "active") throw authErrors.locked();
  await writeAudit(tokens.user.id, "password_reset_code_verified", true);
  return { userId: tokens.user.id, email: tokens.user.email };
}

export async function completePasswordReset(userId: string, email: string, newPassword: string): Promise<SignedIn> {
  ensureConfigured();
  if ((await getProfile(userId)).status !== "active") throw authErrors.locked();
  await setPassword(userId, newPassword);
  await db.profile.update({ where: { userId }, data: { hasPassword: true, mustChangePassword: false } });
  forgetAccount(userId);
  await writeAudit(userId, "password_reset", true);

  const signedIn = await login(email, newPassword);
  // A forgotten password may mean a compromised one: keep only the new session.
  await revokeSession(signedIn.tokens.access_token, "others");
  return signedIn;
}

/* ---------------------------------------------------------------- reauthentication */

/** Emails a code that proves the signed-in person still controls the account's inbox. */
export async function sendReauthCode(account: Account): Promise<{ sent: boolean; resendAvailableAt: Date }> {
  ensureConfigured();
  const { allowed, nextAllowedAt } = await tryRecordSend(reauthKey(account.id));
  if (!allowed) return { sent: false, resendAvailableAt: nextAllowedAt };
  try {
    await call("/auth/v1/otp", { method: "POST", body: { email: account.email, create_user: false } });
  } catch (error) {
    if (error instanceof AuthError && error.status === 429) throw authErrors.emailRateLimited();
    throw error;
  }
  await writeAudit(account.id, "reauth_code_sent", true);
  return { sent: true, resendAvailableAt: nextAllowedAt };
}

export async function verifyReauthCode(account: Account, code: string): Promise<void> {
  ensureConfigured();
  const throttleKey = reauthKey(account.id);
  if (await attemptsExceeded(throttleKey)) throw authErrors.attemptsExceeded();
  const tokens = await verifyCode("email", account.email, code, throttleKey);
  // Verifying signs the user in again. Keep only the session they already had.
  await revokeSession(tokens.access_token, "local");
  if (tokens.user.id !== account.id) throw new AuthError(401, "REAUTH_INVALID", "Mã này thuộc về tài khoản khác.");
  await writeAudit(account.id, "reauth_verified", true);
}
