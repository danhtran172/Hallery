/**
 * Hallery's one lock: a single password for the whole app, set in APP_PASSWORD.
 *
 * Hallery holds a Notion token that can write to the owner's workspace and has no user
 * accounts, so once it is reachable from the Internet anyone with the URL could use it.
 * The cookie carries a hash of the password, never the password itself; changing
 * APP_PASSWORD signs every device out.
 *
 * Web Crypto only, so this runs wherever the proxy does.
 */

export const AUTH_COOKIE = "hallery-auth";

/** A year: this is a personal app on the owner's own devices. */
export const AUTH_MAX_AGE = 60 * 60 * 24 * 365;

export function appPassword(): string | null {
  return process.env.APP_PASSWORD?.trim() || null;
}

/** On Vercel a missing password must lock the app, not open it. */
export function gateMisconfigured(): boolean {
  return !appPassword() && Boolean(process.env.VERCEL);
}

export async function authToken(password: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`hallery-auth:v1:${password}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Compares every character, so the time taken does not reveal how much of a guess matched. */
export function sameToken(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}
