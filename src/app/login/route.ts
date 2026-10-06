import { AUTH_COOKIE, AUTH_MAX_AGE, appPassword, authToken, gateMisconfigured } from "@/lib/auth-gate";

/**
 * The password page. A route handler rather than a page, because every page sits inside
 * the app shell, and the shell's sidebar would show gallery names to whoever is asking.
 */

/** Only a path on this site: never `//elsewhere` or a full URL handed in by a link. */
function safeNext(value: FormDataEntryValue | string | null): string {
  const next = typeof value === "string" ? value : "";
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(next: string, error: string | null, status = 200) {
  const html = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<meta name="theme-color" content="#eeede8" media="(prefers-color-scheme: light)" />
<meta name="theme-color" content="#0b0b0a" media="(prefers-color-scheme: dark)" />
<link rel="manifest" href="/manifest.webmanifest" />
<link rel="apple-touch-icon" href="/apple-icon.png" />
<title>Đăng nhập · Hallery</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: light-dark(#eeede8, #0b0b0a);
    --sheet: light-dark(#ffffff, #161615);
    --ink: light-dark(#1a1917, #eeede9);
    --muted: light-dark(#77736c, #9b978f);
    --line: light-dark(#dad7d0, #34322e);
    --brand: #4b8b60;
    --danger: #c2362b;
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 16px;
    background: var(--bg); color: var(--ink);
    font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  form { width: 100%; max-width: 22rem; padding: 28px 24px; border-radius: 1.75rem; background: var(--sheet);
    display: flex; flex-direction: column; gap: 14px; }
  svg { width: 40px; height: 40px; }
  h1 { margin: 0; font-size: 20px; }
  p { margin: 0; color: var(--muted); }
  input { font: inherit; padding: 10px 14px; border-radius: 999px; border: 1px solid var(--line);
    background: transparent; color: inherit; }
  input:focus { outline: 2px solid var(--brand); outline-offset: 1px; }
  button { font: inherit; font-weight: 600; padding: 10px 20px; border: 0; border-radius: 999px;
    background: var(--brand); color: #fff; }
  .error { color: var(--danger); }
</style>
</head>
<body>
<form method="post" action="/login">
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="2" y="2" width="9" height="11.5" rx="3" fill="#4b8b60" />
    <rect x="13" y="2" width="9" height="7" rx="3" fill="currentColor" opacity="0.18" />
    <rect x="2" y="15.5" width="9" height="6.5" rx="3" fill="currentColor" opacity="0.18" />
    <rect x="13" y="11" width="9" height="11" rx="3" fill="currentColor" opacity="0.88" />
  </svg>
  <h1>Hallery</h1>
  <p>Nhập mật khẩu để mở gallery của bạn.</p>
  <input type="password" name="password" autocomplete="current-password" aria-label="Mật khẩu" placeholder="Mật khẩu" required autofocus />
  <input type="hidden" name="next" value="${escapeHtml(next)}" />
  ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
  <button type="submit">Mở Hallery</button>
</form>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  if (gateMisconfigured()) return page("/", "Hallery chưa được đặt APP_PASSWORD nên đang khoá.", 503);
  const next = safeNext(new URL(request.url).searchParams.get("next"));
  if (!appPassword()) return Response.redirect(new URL(next, request.url), 303);
  return page(next, null);
}

export async function POST(request: Request) {
  const password = appPassword();
  if (!password) return GET(request);

  const form = await request.formData();
  const next = safeNext(form.get("next"));
  const given = form.get("password");
  const expected = await authToken(password);

  if (typeof given !== "string" || (await authToken(given)) !== expected) {
    // A second per wrong guess keeps guessing slow without bothering the owner.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return page(next, "Sai mật khẩu.", 401);
  }

  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      Location: next,
      "Set-Cookie": `${AUTH_COOKIE}=${expected}; Path=/; Max-Age=${AUTH_MAX_AGE}; HttpOnly; SameSite=Lax${secure}`,
    },
  });
}
