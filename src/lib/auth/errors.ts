/**
 * Account errors carry a stable code (the same codes as QuestLog) plus a Vietnamese message
 * that the UI shows as-is. `details` only ever holds non-secret hints such as a resend time.
 */
export class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export const authErrors = {
  notConfigured: () => new AuthError(503, "AUTH_NOT_CONFIGURED", "Hallery chưa được cấu hình dịch vụ tài khoản."),
  authRequired: () => new AuthError(401, "AUTH_REQUIRED", "Hãy đăng nhập để tiếp tục."),
  invalidCredentials: () => new AuthError(401, "INVALID_CREDENTIALS", "Tên đăng nhập/email hoặc mật khẩu không đúng."),
  sessionExpired: () => new AuthError(401, "SESSION_EXPIRED", "Phiên đăng nhập đã kết thúc. Hãy đăng nhập lại."),
  locked: () => new AuthError(423, "ACCOUNT_LOCKED", "Tài khoản này đang bị khoá."),
  registrationDisabled: () => new AuthError(403, "REGISTRATION_DISABLED", "Hiện chưa mở đăng ký tài khoản mới."),
  usernameTaken: () => new AuthError(409, "USERNAME_TAKEN", "Tên đăng nhập này đã có người dùng."),
  emailTaken: () => new AuthError(409, "EMAIL_TAKEN", "Email này đã có tài khoản. Hãy đăng nhập hoặc đặt lại mật khẩu."),
  emailInUse: () => new AuthError(409, "EMAIL_TAKEN", "Email này đã được tài khoản khác dùng."),
  codeInvalid: () => new AuthError(400, "CODE_INVALID", "Mã không đúng hoặc đã hết hạn."),
  attemptsExceeded: () => new AuthError(429, "CODE_ATTEMPTS_EXCEEDED", "Nhập sai quá nhiều lần. Hãy gửi mã mới."),
  accountNotFound: () => new AuthError(404, "ACCOUNT_NOT_FOUND", "Không tìm thấy tài khoản với tên đăng nhập hoặc email này."),
  emailRateLimited: () =>
    new AuthError(429, "EMAIL_RATE_LIMITED", "Hệ thống vừa gửi quá nhiều email nên chưa gửi được mã. Hãy thử lại sau."),
  emailSendFailed: () =>
    new AuthError(
      502,
      "EMAIL_SEND_FAILED",
      "Không gửi được email chứa mã — máy chủ mail của Hallery đang từ chối. Báo cho người quản trị Hallery.",
    ),
  emailNotConfirmed: () =>
    new AuthError(403, "EMAIL_NOT_CONFIRMED", "Hãy xác nhận email trước: nhập mã đã gửi, hoặc gửi mã mới."),
  resendCooldown: (resendAvailableAt: Date) =>
    new AuthError(429, "CODE_RESEND_COOLDOWN", "Chờ một chút rồi hãy xin mã mới.", {
      resendAvailableAt: resendAvailableAt.toISOString(),
    }),
  profileMissing: () => new AuthError(403, "PROFILE_MISSING", "Hồ sơ tài khoản chưa sẵn sàng. Hãy thử lại."),
  usernameRequired: () => new AuthError(403, "USERNAME_REQUIRED", "Hãy chọn tên đăng nhập để hoàn tất tài khoản."),
  passwordChangeRequired: () =>
    new AuthError(403, "PASSWORD_CHANGE_REQUIRED", "Hãy đổi mật khẩu tạm trước khi dùng Hallery."),
  onboardingComplete: () => new AuthError(409, "ONBOARDING_COMPLETE", "Tài khoản này đã có tên đăng nhập."),
  invalidUsername: () =>
    new AuthError(400, "INVALID_USERNAME", "Tên đăng nhập dùng 3–32 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới."),
  passwordPolicy: () => new AuthError(400, "INVALID_PASSWORD_CHANGE", "Dùng mật khẩu mới có ít nhất 12 ký tự."),
  reauthRequired: () => new AuthError(400, "REAUTH_REQUIRED", "Hãy xác nhận bằng mã gửi tới email của bạn."),
  reauthInvalid: () => new AuthError(401, "REAUTH_INVALID", "Phiên xác nhận đã hết hạn. Hãy gửi mã mới."),
  resetTicketInvalid: () => new AuthError(401, "RESET_TICKET_INVALID", "Phiên đặt lại đã hết hạn. Hãy gửi mã mới."),
  rateLimited: () => new AuthError(429, "RATE_LIMITED", "Bạn thao tác quá nhanh. Đợi một phút rồi thử lại."),
  googleDisabled: () => new AuthError(403, "GOOGLE_DISABLED", "Máy chủ này chưa bật đăng nhập bằng Google."),
  oauthExpired: () => new AuthError(410, "OAUTH_FLOW_EXPIRED", "Lượt đăng nhập Google đã hết hạn. Hãy thử lại."),
  oauthCancelled: () => new AuthError(400, "OAUTH_CANCELLED", "Đăng nhập Google chưa hoàn tất. Hãy thử lại."),
  providerFailure: (status: number) =>
    new AuthError(
      status >= 500 ? status : 502,
      "AUTH_PROVIDER_ERROR",
      status >= 500
        ? `Dịch vụ tài khoản đang tạm gián đoạn (HTTP ${status}).`
        : `Không hoàn tất được yêu cầu tài khoản (HTTP ${status}).`,
    ),
};

/** The JSON body every auth endpoint answers with on failure — QuestLog's shape. */
export function authErrorResponse(error: unknown): Response {
  if (error instanceof AuthError) {
    return Response.json(
      { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("Auth request failed", error);
  return Response.json(
    { error: { code: "AUTH_PROVIDER_ERROR", message: "Dịch vụ tài khoản đang tạm gián đoạn." } },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
