import { createClient } from "@supabase/supabase-js";
import { authSettings, isAuthConfigured } from "@/lib/auth/config";

/**
 * Checks a Supabase access token. With the project's asymmetric signing keys this happens
 * locally against the cached JWKS — no request per page — and only a legacy symmetric
 * secret makes supabase-js ask the Auth server instead.
 *
 * A valid signature says who the caller is, nothing more: whether the account is locked
 * or still onboarding is read from `profiles` by `getAccount`, on every request.
 */

export type AccessClaims = { sub: string; email: string | null; sessionId: string | null; exp: number };

type AuthClient = ReturnType<typeof createClient>["auth"];
let client: AuthClient | null = null;

function authClient(): AuthClient {
  if (!client) {
    const settings = authSettings();
    client = createClient(settings.url, settings.publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }).auth;
  }
  return client;
}

export async function verifyAccessToken(token: string | undefined | null): Promise<AccessClaims | null> {
  if (!token || !isAuthConfigured()) return null;
  try {
    const { data, error } = await authClient().getClaims(token);
    if (error || !data?.claims?.sub) return null;
    const claims = data.claims as Record<string, unknown>;
    return {
      sub: String(claims.sub),
      email: typeof claims.email === "string" ? claims.email : null,
      sessionId: typeof claims.session_id === "string" ? claims.session_id : null,
      exp: typeof claims.exp === "number" ? claims.exp : 0,
    };
  } catch (error) {
    console.warn("Access token check failed", error);
    return null;
  }
}

/** Seconds until the token's own `exp`, read without verifying — only to decide on a refresh. */
export function secondsLeft(token: string): number {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: unknown };
    return typeof payload.exp === "number" ? payload.exp - Math.floor(Date.now() / 1000) : 0;
  } catch {
    return 0;
  }
}
