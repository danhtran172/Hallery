/**
 * Creates Hallery's first administrator — QuestLog's BootstrapAdminService, as a one-off
 * script, because a serverless deploy has no "startup" to hang it on and the bootstrap
 * password should not sit in Vercel's environment for good.
 *
 *   $env:HALLERY_BOOTSTRAP_ADMIN_USERNAME = "<username>"
 *   $env:HALLERY_BOOTSTRAP_ADMIN_EMAIL    = "<email>"
 *   $env:HALLERY_BOOTSTRAP_ADMIN_PASSWORD = "<temporary password>"
 *   node scripts/bootstrap-admin.mjs
 *
 * Needs SUPABASE_URL, SUPABASE_SECRET_KEY and DIRECT_URL (or DATABASE_URL) from .env, and
 * the accounts migration applied. Idempotent: if the username or email already has an
 * account, nothing is changed. The account is created confirmed, as `admin`, and must
 * replace the temporary password at its first sign-in. Its first sign-in also takes every
 * workspace that has no owner yet (the data copied from the old dev.db).
 */
import "dotenv/config";
import pg from "pg";

const username = process.env.HALLERY_BOOTSTRAP_ADMIN_USERNAME?.trim();
const email = process.env.HALLERY_BOOTSTRAP_ADMIN_EMAIL?.trim();
const password = process.env.HALLERY_BOOTSTRAP_ADMIN_PASSWORD;
const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, "");
const secret = (process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY)?.trim();
const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;

if (!username || !email || !password) {
  console.error("Đặt đủ HALLERY_BOOTSTRAP_ADMIN_USERNAME, _EMAIL và _PASSWORD trước khi chạy.");
  process.exit(1);
}
if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
  console.error("Tên đăng nhập dùng 3–32 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới.");
  process.exit(1);
}
if (password.length < 12) {
  console.error("Mật khẩu tạm cần ít nhất 12 ký tự.");
  process.exit(1);
}
if (!url || !secret || !connectionString?.startsWith("postgres")) {
  console.error("Thiếu SUPABASE_URL, SUPABASE_SECRET_KEY hoặc DIRECT_URL trong .env.");
  process.exit(1);
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  const taken = await client.query(
    "select 1 from public.profiles where normalized_username = $1 or lower(email) = lower($2) limit 1",
    [username.toLowerCase(), email],
  );
  if (taken.rowCount) {
    console.log("Tên đăng nhập hoặc email này đã có tài khoản — không đổi gì.");
    process.exit(0);
  }

  const response = await fetch(`${url}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: secret, Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { username } }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(`Supabase không tạo được tài khoản (HTTP ${response.status}): ${body.msg ?? body.message ?? "không rõ lý do"}`);
    process.exitCode = 1;
  } else {
    // The Auth trigger has just made a plain `user` profile; promote it.
    await client.query(
      `update public.profiles
          set role = 'admin', must_change_password = true, admin_mfa_required = true, signup_method = 'bootstrap'
        where user_id = $1`,
      [body.id],
    );
    console.log(`Đã tạo admin "${username}". Đăng nhập rồi đổi mật khẩu tạm; sau đó xoá biến mật khẩu khỏi terminal.`);
  }
} finally {
  await client.end();
}
