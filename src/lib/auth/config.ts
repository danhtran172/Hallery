/**
 * Supabase Auth settings, read from the environment (QuestLog's SupabaseAuthOptions).
 * The secret key never leaves the server; nothing here is sent to a browser except the
 * three booleans in `publicAuthConfig`.
 */

export type AuthSettings = {
  url: string;
  publishableKey: string;
  secretKey: string;
  registrationEnabled: boolean;
  googleEnabled: boolean;
  googleRedirectUrl: string;
};

function first(...names: string[]): string {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return "";
}

export function authSettings(): AuthSettings {
  return {
    url: first("SUPABASE_URL").replace(/\/+$/, ""),
    // Supabase now calls these the publishable and secret keys; the legacy names still work.
    publishableKey: first("SUPABASE_PUBLISHABLE_KEY", "SUPABASE_ANON_KEY"),
    secretKey: first("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"),
    // Open unless explicitly switched off, as in QuestLog.
    registrationEnabled: first("HALLERY_REGISTRATION_ENABLED").toLowerCase() !== "false",
    googleEnabled: first("SUPABASE_GOOGLE_ENABLED").toLowerCase() === "true",
    googleRedirectUrl: first("SUPABASE_GOOGLE_REDIRECT_URL"),
  };
}

export function isAuthConfigured(settings = authSettings()): boolean {
  return URL.canParse(settings.url) && Boolean(settings.publishableKey) && Boolean(settings.secretKey);
}

/**
 * Google is offered only when it is switched on AND has its one allowlisted callback URL —
 * https, or loopback during development, with no query or fragment. The URL is never
 * derived from request headers.
 */
export function isGoogleReady(settings = authSettings()): boolean {
  if (!isAuthConfigured(settings) || !settings.googleEnabled || !URL.canParse(settings.googleRedirectUrl)) return false;
  const redirect = new URL(settings.googleRedirectUrl);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname);
  return (redirect.protocol === "https:" || loopback) && !redirect.search && !redirect.hash;
}

export type PublicAuthConfig = { configured: boolean; registrationEnabled: boolean; googleEnabled: boolean };

export function publicAuthConfig(): PublicAuthConfig {
  const settings = authSettings();
  return {
    configured: isAuthConfigured(settings),
    registrationEnabled: settings.registrationEnabled,
    googleEnabled: isGoogleReady(settings),
  };
}
