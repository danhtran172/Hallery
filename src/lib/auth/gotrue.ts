import { AuthError, authErrors } from "@/lib/auth/errors";
import { authSettings, isAuthConfigured } from "@/lib/auth/config";

/**
 * A thin client for Supabase Auth's REST API (GoTrue), as QuestLog's gateway uses it.
 * Free of Prisma so the proxy can import it to refresh sessions.
 */

export type GoTrueIdentity = { provider: string; created_at?: string | null };

export type GoTrueUser = {
  id: string;
  email: string;
  email_confirmed_at?: string | null;
  created_at?: string | null;
  identities?: GoTrueIdentity[] | null;
};

export type GoTrueTokens = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at?: number;
  user: GoTrueUser;
};

type CallOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  /** A user's access token; otherwise the call goes out as the app (publishable key). */
  bearer?: string;
  /** Admin calls: the secret key in both headers. */
  service?: boolean;
};

/** Every call is bounded so a hung provider cannot hold a request open. */
const TIMEOUT_MS = 15_000;

export function ensureConfigured() {
  if (!isAuthConfigured()) throw authErrors.notConfigured();
}

async function send(path: string, { method = "GET", body, bearer, service }: CallOptions): Promise<Response> {
  const settings = authSettings();
  const key = service ? settings.secretKey : settings.publishableKey;
  const headers: Record<string, string> = { apikey: key };
  if (service) headers.Authorization = `Bearer ${settings.secretKey}`;
  else if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  try {
    return await fetch(`${settings.url}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(`Supabase ${method} ${path.split("?")[0]} could not be reached`, error);
    throw authErrors.providerFailure(503);
  }
}

type ProviderError = { status: number; code: string | null; message: string | null };

async function readProviderError(response: Response): Promise<ProviderError> {
  const text = await response.text().catch(() => "");
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    const pick = (...names: string[]) => {
      for (const name of names) if (typeof json[name] === "string") return json[name] as string;
      return null;
    };
    return {
      status: response.status,
      code: pick("error_code", "code"),
      message: pick("msg", "message", "error_description"),
    };
  } catch {
    // An HTML or plain-text failure maps to the generic error below.
    return { status: response.status, code: null, message: null };
  }
}

/** Turns a provider failure into a safe error. The path is logged, never the query string. */
function mapProviderError(path: string, method: string, failure: ProviderError): AuthError {
  const message = failure.message?.toLowerCase() ?? "";
  if ((failure.status === 400 || failure.status === 401) && (message.includes("credential") || message.includes("password"))) {
    return authErrors.invalidCredentials();
  }
  console.warn(`Supabase ${method} ${path.split("?")[0]} failed with HTTP ${failure.status} (${failure.code ?? "no code"}).`);
  if (failure.status === 429) return new AuthError(429, failure.code ?? "RATE_LIMITED", "Thử quá nhiều lần. Đợi một lúc rồi thử lại.");
  // Judged by the provider's code, not its wording: "Error sending confirmation email" (a
  // mail-server failure) also mentions "email" and "confirm", and once read as "not
  // confirmed yet" it hid the real failure behind a code step whose code never came.
  if (failure.code === "email_not_confirmed") return authErrors.emailNotConfirmed();
  if (message.includes("sending") && message.includes("email")) return authErrors.emailSendFailed();
  if (message.includes("already")) return new AuthError(409, failure.code ?? "ALREADY_EXISTS", "Email hoặc tên đăng nhập này đã có tài khoản.");
  const error = authErrors.providerFailure(failure.status);
  return new AuthError(error.status, failure.code ?? error.code, error.message);
}

/** A call whose failure is an error. Also returns the provider's clock (Date header). */
export async function call<T>(path: string, options: CallOptions = {}): Promise<{ data: T; providerNow: Date }> {
  const response = await send(path, options);
  if (!response.ok) throw mapProviderError(path, options.method ?? "GET", await readProviderError(response));
  const text = await response.text();
  const date = response.headers.get("date");
  return {
    data: (text ? JSON.parse(text) : null) as T,
    providerNow: date && !Number.isNaN(Date.parse(date)) ? new Date(date) : new Date(),
  };
}

/** A call whose failure the caller inspects itself (status + provider code). */
export async function callRaw(path: string, options: CallOptions = {}): Promise<{ ok: boolean; status: number; code: string | null; json: unknown }> {
  const response = await send(path, options);
  if (response.ok) {
    const text = await response.text();
    return { ok: true, status: response.status, code: null, json: text ? JSON.parse(text) : null };
  }
  const failure = await readProviderError(response);
  return { ok: false, status: response.status, code: failure.code, json: null };
}

export async function refreshTokens(refreshToken: string): Promise<GoTrueTokens> {
  const { data } = await call<GoTrueTokens>("/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    body: { refresh_token: refreshToken },
  });
  return data;
}

/**
 * Supabase logout scope: undefined (provider default, every session), "local" (this
 * session only) or "others" (every session except this one). Idempotent: an expired token
 * must not stop local cleanup.
 */
export async function revokeSession(accessToken: string, scope?: "local" | "others"): Promise<void> {
  if (!isAuthConfigured() || !accessToken) return;
  await send(scope ? `/auth/v1/logout?scope=${scope}` : "/auth/v1/logout", { method: "POST", bearer: accessToken }).catch(
    () => undefined,
  );
}
