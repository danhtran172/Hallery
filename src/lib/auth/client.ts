import type { Account } from "@/lib/auth/account-types";

/**
 * Browser side of /api/auth. Errors keep the server's code (so a screen can react to,
 * say, EMAIL_NOT_CONFIRMED) and its Vietnamese message (so it can simply show it).
 */

export class AuthRequestError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details?: { resendAvailableAt?: string },
  ) {
    super(message);
    this.name = "AuthRequestError";
  }
}

export async function authRequest<T>(path: string, body?: unknown, method: "POST" | "PATCH" | "GET" = "POST"): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/auth/${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch {
    throw new AuthRequestError("Không kết nối được tới Hallery. Kiểm tra mạng rồi thử lại.", "NETWORK", 0);
  }
  if (response.status === 204) return undefined as T;

  const payload = (await response.json().catch(() => null)) as
    | { error?: { code?: string; message?: string; details?: { resendAvailableAt?: string } } }
    | null;
  if (!response.ok) {
    const error = payload?.error;
    throw new AuthRequestError(
      error?.message ?? `Yêu cầu không thành công (HTTP ${response.status}).`,
      error?.code ?? "HTTP_ERROR",
      response.status,
      error?.details,
    );
  }
  return payload as T;
}

export const errorCode = (error: unknown) => (error instanceof AuthRequestError ? error.code : null);
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Đã có lỗi không mong muốn. Thử lại sau giây lát.";
/** When the server says "wait", the moment the next code may be requested. */
export const resendAvailableAtOf = (error: unknown) =>
  error instanceof AuthRequestError ? error.details?.resendAvailableAt ?? null : null;

export type AccountResponse = { account: Account };
export type CodeSentResponse = { sent: true; resendAvailableAt: string };

/** Signs this device out and starts over at the sign-in page. */
export async function signOut() {
  await authRequest("logout").catch(() => undefined);
  // A full load on purpose: the root layout (sidebar, galleries) must be drawn again for
  // nobody, which a client-side navigation would keep on screen.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign("/login");
}
