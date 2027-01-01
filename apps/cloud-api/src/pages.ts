/**
 * Small HTML pages served by the gateway for the links in account emails
 * (`/verify-email?token=...`, `/reset-password?token=...`).
 *
 * The pages use plain HTML forms that post back to the gateway itself, so no
 * script runs in the browser and the token never goes into JavaScript. Every
 * value that comes back into the page is escaped.
 */

const STYLE = `
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 32px 16px; background: #fcfbfe; color: #0c1424;
    font-family: Vazirmatn, IRANSans, "SF Pro Text", -apple-system, "Segoe UI", Tahoma, sans-serif; }
  main { max-width: 420px; margin: 0 auto; background: #ffffff; border: 1px solid #e8e6f0;
    border-radius: 16px; padding: 24px; box-shadow: 0 2px 10px rgba(12, 20, 36, 0.05); }
  h1 { font-size: 1.2rem; margin: 0 0 12px; }
  p { margin: 8px 0; font-size: 0.92rem; line-height: 1.7; }
  label { display: block; margin: 12px 0 4px; font-size: 0.85rem; color: #6b7185; }
  input { width: 100%; box-sizing: border-box; padding: 9px 10px; font-size: 0.92rem;
    border: 1px solid #e8e6f0; border-radius: 10px; background: #fcfbfe; color: #0c1424; }
  button { margin-top: 16px; width: 100%; padding: 10px; font-size: 0.95rem; border: 0;
    border-radius: 10px; background: #4b4be0; color: #ffffff; cursor: pointer; }
  .note { color: #6b7185; font-size: 0.82rem; }
`;

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

export function messagePage(title: string, message: string): string {
  return page(title, `<h1>${escapeHtml(title)}</h1>\n<p>${escapeHtml(message)}</p>`);
}

export function verifyEmailPage(token: string): string {
  return page(
    "تأیید ایمیل Kia.AI",
    `<h1>تأیید ایمیل Kia.AI</h1>
<p>برای تأیید این نشانی ایمیل، دکمه را بزن.</p>
<form method="post" action="/verify-email">
<input type="hidden" name="token" value="${escapeHtml(token)}">
<button type="submit">تأیید ایمیل</button>
</form>
<p class="note">اگر این حساب را نساخته‌ای، این صفحه را ببند.</p>`,
  );
}

export function resetPasswordPage(token: string): string {
  return page(
    "بازیابی رمز عبور Kia.AI",
    `<h1>بازیابی رمز عبور Kia.AI</h1>
<p>رمز تازه را وارد کن. دست‌کم ۸ نویسه باشد.</p>
<form method="post" action="/reset-password">
<input type="hidden" name="token" value="${escapeHtml(token)}">
<label for="password">رمز تازه</label>
<input id="password" name="password" type="password" autocomplete="new-password" minlength="8" required>
<label for="confirm">تکرار رمز تازه</label>
<input id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="8" required>
<button type="submit">ذخیرهٔ رمز تازه</button>
</form>
<p class="note">بعد از تغییر رمز، همهٔ دستگاه‌ها از حساب خارج می‌شوند.</p>`,
  );
}

/** Tokens are base64url with a short prefix; anything else is refused. */
export function isPlausibleToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{16,200}$/.test(value);
}
