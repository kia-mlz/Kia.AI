import { describe, expect, test } from "bun:test";
import { FakeProvider } from "@kia/providers";
import { AuthStore, KiaDatabase } from "@kia/storage";
import { createGateway } from "../src/gateway.ts";

async function setup() {
  const database = KiaDatabase.open({ path: ":memory:" });
  database.migrate();
  const auth = new AuthStore(database);
  const created = await auth.createUser({
    tenantId: "home",
    email: "ali@example.com",
    password: "correct horse",
  });
  if (!created.ok) throw new Error("setup failed");
  const gateway = createGateway({
    keys: new Map(),
    provider: new FakeProvider([{ text: "hi" }]),
    auth,
    version: "test",
  });
  return { auth, user: created.user, gateway };
}

function form(path: string, fields: Record<string, string>): Request {
  return new Request(`http://gateway.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
}

describe("gateway email link pages", () => {
  test("the verify page is HTML with no-store and a strict security policy", async () => {
    const { auth, user, gateway } = await setup();
    const issued = auth.createEmailVerification(user.id);
    if (!issued.ok) return;
    const response = await gateway.fetch(
      new Request(`http://gateway.test/verify-email?token=${issued.token}`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await response.text();
    expect(html).toContain(`value="${issued.token}"`);
    expect(html).toContain("تأیید ایمیل Kia.AI");
    expect(html).not.toContain("<script");
  });

  test("a missing or malformed token gets an error page and is never reflected", async () => {
    const { gateway } = await setup();
    const missing = await gateway.fetch(new Request("http://gateway.test/verify-email"));
    expect(missing.status).toBe(400);
    expect(await missing.text()).toContain("لینک نامعتبر");

    const evil = '<script>alert("x")</script>';
    const bad = await gateway.fetch(
      new Request(`http://gateway.test/reset-password?token=${encodeURIComponent(evil)}`),
    );
    expect(bad.status).toBe(400);
    const html = await bad.text();
    expect(html).toContain("لینک نامعتبر");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert(");
  });

  test("posting the verify form confirms the email once", async () => {
    const { auth, user, gateway } = await setup();
    const issued = auth.createEmailVerification(user.id);
    if (!issued.ok) return;
    const page = await gateway.fetch(
      new Request(`http://gateway.test/verify-email?token=${issued.token}`),
    );
    expect(page.status).toBe(200);

    const done = await gateway.fetch(form("/verify-email", { token: issued.token }));
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("ایمیل تأیید شد");
    expect(auth.getUser(user.id)?.emailVerifiedAt).toBeTruthy();

    const again = await gateway.fetch(form("/verify-email", { token: issued.token }));
    expect(again.status).toBe(400);
    expect(await again.text()).toContain("تأیید نشد");

    const malformed = await gateway.fetch(form("/verify-email", { token: "short" }));
    expect(malformed.status).toBe(400);
  });

  test("the reset form checks the two passwords, the length, and the token", async () => {
    const { auth, user, gateway } = await setup();
    const issued = auth.createPasswordReset(user.email);
    if (!issued.ok) return;

    const page = await gateway.fetch(
      new Request(`http://gateway.test/reset-password?token=${issued.token}`),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('name="password"');
    expect(html).toContain('name="confirm"');
    expect(html).toContain(`value="${issued.token}"`);

    const mismatch = await gateway.fetch(
      form("/reset-password", {
        token: issued.token,
        password: "new long password",
        confirm: "different long password",
      }),
    );
    expect(mismatch.status).toBe(400);
    expect(await mismatch.text()).toContain("یکسان نیستند");

    const weak = await gateway.fetch(
      form("/reset-password", {
        token: issued.token,
        password: "short",
        confirm: "short",
      }),
    );
    expect(weak.status).toBe(400);
    expect(await weak.text()).toContain("۸ نویسه");

    const done = await gateway.fetch(
      form("/reset-password", {
        token: issued.token,
        password: "new long password",
        confirm: "new long password",
      }),
    );
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("رمز عوض شد");
    expect(await auth.verifyPassword(user.id, "new long password")).toBe(true);
    expect(await auth.verifyPassword(user.id, "correct horse")).toBe(false);

    const reused = await gateway.fetch(
      form("/reset-password", {
        token: issued.token,
        password: "another long password",
        confirm: "another long password",
      }),
    );
    expect(reused.status).toBe(400);
    expect(await reused.text()).toContain("رمز عوض نشد");
  });

  test("email pages need an account store and refuse other methods", async () => {
    const noAuth = createGateway({
      keys: new Map([["key-a", "tenant-a"]]),
      provider: new FakeProvider([{ text: "hi" }]),
    });
    const unavailable = await noAuth.fetch(
      new Request("http://gateway.test/verify-email?token=kev_aaaaaaaaaaaaaaaaaaaa"),
    );
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).toContain("حساب‌ها فعال نیستند");

    const { gateway } = await setup();
    const wrongMethod = await gateway.fetch(
      new Request("http://gateway.test/reset-password", { method: "PUT" }),
    );
    expect(wrongMethod.status).toBe(405);
  });
});
