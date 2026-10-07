/**
 * What the browser may know about the signed-in account. Shared by server and client
 * code, so nothing here imports server modules.
 */
export type Account = {
  id: string;
  username: string | null;
  email: string;
  role: "admin" | "user";
  status: "active" | "locked";
  emailVerified: boolean;
  mustChangePassword: boolean;
  adminMfaRequired: boolean;
  onboarding: "complete" | "usernameRequired";
  hasPassword: boolean;
};

/** QuestLog's username rule: 3–32 ASCII letters, digits, dot, dash or underscore. */
export const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,32}$/;
export const SIGNUP_PASSWORD_MIN = 8;
/** Password changes and resets ask for more than sign-up does, as in QuestLog. */
export const NEW_PASSWORD_MIN = 12;
export const EMAIL_CODE_LENGTH = 6;

/** Keeps the digits and cuts to length — pasting "Mã: 123 456" still gives "123456". */
export function normalizeEmailCode(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, EMAIL_CODE_LENGTH);
}

export function isEmailCode(code: string): boolean {
  return /^\d{6,10}$/.test(code);
}
