# Tài khoản Hallery — cài đặt

Hallery dùng **Supabase Auth** cho tài khoản, theo đúng mô hình của QuestLog
(`D:\Workspace\Questlog_Project\docs\AUTH_SETUP.md`): đăng ký có xác nhận email bằng **mã 6 số**,
đăng nhập bằng **tên đăng nhập hoặc email**, quên mật khẩu bằng mã, Google, trang **Tài khoản**
(đổi tên đăng nhập / email / mật khẩu — mỗi thay đổi xác nhận bằng mã gửi qua email), vai trò
`admin` / `user`, khoá tài khoản.

Mỗi tài khoản có **workspace Notion, gallery và token riêng**. `Workspace.ownerId` trỏ tới người
dùng; mọi trang, Server Action và route đều kiểm tra quyền sở hữu (`src/lib/auth/access.ts`).
Gallery của người khác trông y như không tồn tại.

Không có fallback: thiếu cấu hình Supabase thì **không ai đăng nhập được** và app khoá.
`APP_PASSWORD` cũ đã bị bỏ.

## 1. Biến môi trường (`.env` và Vercel)

| Biến | Ghi chú |
|---|---|
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Project Settings → API Keys → publishable (`sb_publishable_…`) |
| `SUPABASE_SECRET_KEY` | secret (`sb_secret_…`) — **chỉ server**, không bao giờ ra trình duyệt |
| `HALLERY_REGISTRATION_ENABLED` | `false` để đóng đăng ký mới (mặc định mở) |
| `SUPABASE_GOOGLE_ENABLED` | `true` để bật Google (xem §5) |
| `SUPABASE_GOOGLE_REDIRECT_URL` | `https://<domain>/api/auth/google/callback` (local: `http://localhost:3000/...`) |

## 2. Chạy migration

```bash
npx prisma migrate deploy
```

Migration `20261007000000_accounts` tạo `profiles`, `account_audit_events`, trigger
`auth.users → profiles`, hàm `custom_access_token_hook`, cột `Workspace.ownerId`, và hai bảng
trạng thái server (`AuthThrottle`, `AuthTicket`). Mọi bảng mới đều bật RLS.

> ⚠ `prisma migrate dev` không dùng được với Supabase nữa (shadow DB không có schema `auth`).
> Chỉ dùng `migrate deploy`.

## 3. Cấu hình Supabase Auth (dashboard)

1. **Authentication → Sign In / Providers → Email**: bật **Confirm email**; Email OTP length `6`;
   Email OTP expiration `600` giây.
2. **Authentication → URL Configuration**: Site URL = địa chỉ Hallery (local `http://localhost:3000`).
3. **Authentication → Emails → SMTP Settings**: cấu hình SMTP riêng (Resend, Gmail SMTP, SES…).
   Bộ gửi mặc định của Supabase **chỉ gửi cho thành viên của project** và chỉ vài mail mỗi giờ —
   người khác sẽ không nhận được mã đăng ký hay mã quên mật khẩu.
4. **Authentication → Emails → Templates** — mã, không phải link (giống QuestLog):
   - **Confirm signup**: `Mã đăng ký Hallery của bạn: {{ .Token }}` (bỏ `{{ .ConfirmationURL }}`)
   - **Reset Password**: `Mã đặt lại mật khẩu Hallery: {{ .Token }}`
   - **Magic Link**: `Mã xác nhận Hallery: {{ .Token }}` — Hallery dùng mẫu này cho mã xác nhận
     khi đổi tên đăng nhập / email / mật khẩu.
   - **Change Email Address**: giữ link mặc định. Email mới có hiệu lực sau khi bấm link.
5. (Tuỳ chọn, như QuestLog) **Authentication → Hooks → Custom Access Token** → chọn
   `public.custom_access_token_hook`. Hallery không phụ thuộc vào nó: vai trò và trạng thái khoá
   được đọc từ `profiles` ở mỗi request.

## 4. Tạo admin đầu tiên

```powershell
$env:HALLERY_BOOTSTRAP_ADMIN_USERNAME = "<tên đăng nhập>"
$env:HALLERY_BOOTSTRAP_ADMIN_EMAIL = "<email>"
$env:HALLERY_BOOTSTRAP_ADMIN_PASSWORD = "<mật khẩu tạm, ≥ 12 ký tự>"
node scripts/bootstrap-admin.mjs
Remove-Item Env:HALLERY_BOOTSTRAP_ADMIN_PASSWORD
```

Chạy lại không sao (đã có thì không đổi gì). Lần đăng nhập đầu, admin **bắt buộc đổi mật khẩu tạm**.
Cũng lần đó, admin **nhận mọi workspace chưa có chủ** — tức dữ liệu chép từ `dev.db` cũ. Hãy để
tài khoản của bạn là admin đầu tiên đăng nhập.

## 5. Google

1. Google Cloud Console → OAuth client kiểu **Web application**, redirect URI:
   `https://<project-ref>.supabase.co/auth/v1/callback`.
2. Supabase → **Authentication → Providers → Google**: bật, dán client ID + secret.
3. **Authentication → URL Configuration → Redirect URLs**: thêm callback của Hallery kèm `**`
   (Hallery gắn `?state=…` vào): `http://localhost:3000/api/auth/google/callback**` và
   `https://<domain>/api/auth/google/callback**`.
4. Đặt `SUPABASE_GOOGLE_ENABLED=true` và `SUPABASE_GOOGLE_REDIRECT_URL` (cùng URL, không có `**`).

Tài khoản Google mới phải **chọn tên đăng nhập** trước khi vào Hallery. Email Google trùng một tài
khoản **đã xác nhận** thì đăng nhập vào tài khoản đó (Supabase tự liên kết).

Khác QuestLog một điểm: QuestLog mở Google trong popup rồi hỏi vòng (vì có bản desktop); Hallery
chỉ là web/PWA nên **chuyển hẳn trang** sang Google rồi quay về — popup không chạy được trong app
đã cài trên điện thoại. PKCE verifier nằm trong cookie HttpOnly, đổi code ở server.

## 6. Kiểm tra

1. Mở Hallery khi chưa đăng nhập → về `/login`.
2. Tạo tài khoản → nhận mã 6 số → nhập đúng là vào app. Đăng nhập trước khi xác nhận → mở lại bước mã.
3. Đăng nhập bằng tên đăng nhập hoặc email.
4. Thanh bên → **Tài khoản**: đổi tên / email / mật khẩu đều hỏi mã email; Đăng xuất.
5. **Quên mật khẩu?** → mã → mật khẩu mới → vào app (các thiết bị khác bị đăng xuất).
6. Tài khoản thứ hai không thấy gallery của tài khoản đầu; mở thẳng URL gallery của người khác → 404.
7. Khoá tài khoản (`update profiles set status = 'locked' …`) → request kế tiếp bị đẩy ra.

## Giới hạn đã biết

- **Ảnh bìa** (`/api/covers/<pageId>`) chỉ đòi đăng nhập, không kiểm chủ — cache ảnh dùng chung
  theo id trang Notion. Id trang là UUID 128-bit, không đoán được; header đã đổi sang `private`.
- **Chưa có MFA (TOTP)** — QuestLog cũng chưa làm (chỉ có cột `admin_mfa_required`).
- **Chưa có màn quản trị tài khoản** — QuestLog cũng không có; khoá/mở và đổi vai trò làm bằng SQL.
- Mỗi request có thêm 1 truy vấn đọc `profiles`; giới hạn tần suất (10 lần/phút/IP cho mọi endpoint
  `/api/auth/*`) tốn thêm 2 truy vấn mỗi lần gọi.
