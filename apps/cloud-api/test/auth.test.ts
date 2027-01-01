import { describe, expect, test } from "bun:test";
import { CloudProvider, FakeProvider } from "@kia/providers";
import { AuthStore, KiaDatabase } from "@kia/storage";
import { createGateway } from "../src/gateway.ts";
import { DevMailer } from "../src/mail.ts";

async function setup() {
  const database = KiaDatabase.open({ path: ":memory:" });
  database.migrate();
  const auth = new AuthStore(database);
  const user = await auth.createUser({
    tenantId: "tenant-a",
    email: "ali@example.com",
    password: "correct horse",
  });
  if (!user.ok) throw new Error("user setup failed");
  const provider = new FakeProvider([{ text: "hello from the model" }], {
    models: [
      {
        id: "kia-chat",
        provider: "fake",
        supportsTools: true,
        supportsVision: false,
        supportsEmbedding: false,
        supportsStreaming: true,
      },
    ],
  });
  const mailer = new DevMailer({ write: () => {} });
  const gateway = createGateway({
    keys: new Map([["platform-key", "tenant-platform"]]),
    provider,
    auth,
    mailer,
    publicUrl: "https://cloud.kia.test",
    version: "test",
  });
  return { database, auth, user: user.user, gateway, mailer };
}

function json(path: string, body: unknown, token?: string, method = "POST"): Request {
  return new Request(`http://gateway.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(method === "GET" || method === "DELETE" ? {} : { body: JSON.stringify(body) }),
  });
}

async function login(gateway: Awaited<ReturnType<typeof setup>>["gateway"]) {
  const response = await gateway.fetch(
    json("/v1/auth/login", {
      email: "ali@example.com",
      password: "correct horse",
      deviceName: "MacBook",
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    accessToken: string;
    refreshToken: string;
    session: { id: string; deviceName: string; current?: boolean };
    user: { id: string; email: string; tenantId: string };
  };
}

describe("gateway accounts and sessions", () => {
  test("login rejects a wrong password and needs both fields", async () => {
    const { gateway } = await setup();
    const wrong = await gateway.fetch(
      json("/v1/auth/login", { email: "ali@example.com", password: "nope" }),
    );
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toMatchObject({ error: { code: "unauthorized" } });

    const unknown = await gateway.fetch(
      json("/v1/auth/login", { email: "nobody@example.com", password: "correct horse" }),
    );
    expect(unknown.status).toBe(401);

    const missing = await gateway.fetch(json("/v1/auth/login", { email: "ali@example.com" }));
    expect(missing.status).toBe(400);
  });

  test("login issues tokens that work on model endpoints and /v1/auth/me", async () => {
    const { gateway } = await setup();
    const session = await login(gateway);
    expect(session.accessToken.startsWith("kat_")).toBe(true);
    expect(session.refreshToken.startsWith("krt_")).toBe(true);
    expect(session.user).toMatchObject({ email: "ali@example.com", tenantId: "tenant-a" });
    expect(session.session.deviceName).toBe("MacBook");

    const models = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${session.accessToken}` },
      }),
    );
    expect(models.status).toBe(200);

    const me = await gateway.fetch(
      new Request("http://gateway.test/v1/auth/me", {
        headers: { authorization: `Bearer ${session.accessToken}` },
      }),
    );
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      tenantId: "tenant-a",
      user: { email: "ali@example.com" },
      sessionId: session.session.id,
    });

    const sessions = await gateway.fetch(
      new Request("http://gateway.test/v1/auth/sessions", {
        headers: { authorization: `Bearer ${session.accessToken}` },
      }),
    );
    const listed = (await sessions.json()) as { sessions: Array<{ id: string; current: boolean }> };
    expect(listed.sessions).toHaveLength(1);
    expect(listed.sessions[0]).toMatchObject({ id: session.session.id, current: true });
  });

  test("refresh rotates tokens and logout or session revoke ends access", async () => {
    const { gateway } = await setup();
    const session = await login(gateway);

    const refreshed = await gateway.fetch(
      json("/v1/auth/refresh", { refreshToken: session.refreshToken }),
    );
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { accessToken: string; refreshToken: string };

    const oldRefresh = await gateway.fetch(
      json("/v1/auth/refresh", { refreshToken: session.refreshToken }),
    );
    expect(oldRefresh.status).toBe(401);

    const oldAccess = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${session.accessToken}` },
      }),
    );
    expect(oldAccess.status).toBe(401);

    const logout = await gateway.fetch(
      json("/v1/auth/logout", { refreshToken: next.refreshToken }),
    );
    expect(logout.status).toBe(200);
    const afterLogout = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${next.accessToken}` },
      }),
    );
    expect(afterLogout.status).toBe(401);
    const refreshAfterLogout = await gateway.fetch(
      json("/v1/auth/refresh", { refreshToken: next.refreshToken }),
    );
    expect(refreshAfterLogout.status).toBe(401);
  });

  test("a user can revoke one device session and keep the other", async () => {
    const { gateway } = await setup();
    const laptop = await login(gateway);
    const phoneResponse = await gateway.fetch(
      json("/v1/auth/login", {
        email: "ali@example.com",
        password: "correct horse",
        deviceName: "Phone",
      }),
    );
    const phone = (await phoneResponse.json()) as {
      accessToken: string;
      session: { id: string };
    };

    const sessions = await gateway.fetch(
      new Request("http://gateway.test/v1/auth/sessions", {
        headers: { authorization: `Bearer ${laptop.accessToken}` },
      }),
    );
    const listed = (await sessions.json()) as { sessions: Array<{ id: string }> };
    expect(listed.sessions).toHaveLength(2);

    const revoke = await gateway.fetch(
      new Request(`http://gateway.test/v1/auth/sessions/${phone.session.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${laptop.accessToken}` },
      }),
    );
    expect(revoke.status).toBe(200);
    expect(await revoke.json()).toEqual({ ok: true, revoked: true });

    const phoneAccess = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${phone.accessToken}` },
      }),
    );
    expect(phoneAccess.status).toBe(401);
    const laptopAccess = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${laptop.accessToken}` },
      }),
    );
    expect(laptopAccess.status).toBe(200);
  });

  test("account API keys authenticate and stop working after revoke", async () => {
    const { gateway, auth, user } = await setup();
    const created = auth.createApiKey(user.id, "ci");
    if (!created.ok) return;
    const ok = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${created.key}` },
      }),
    );
    expect(ok.status).toBe(200);
    const me = await gateway.fetch(
      new Request("http://gateway.test/v1/auth/me", {
        headers: { authorization: `Bearer ${created.key}` },
      }),
    );
    expect(await me.json()).toMatchObject({
      user: { email: "ali@example.com" },
      keyId: created.id,
    });

    // Platform keys have no user sessions.
    const platformSessions = await gateway.fetch(
      new Request("http://gateway.test/v1/auth/sessions", {
        headers: { authorization: "Bearer platform-key" },
      }),
    );
    expect(platformSessions.status).toBe(400);

    auth.revokeApiKey(user.id, created.id);
    const revoked = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${created.key}` },
      }),
    );
    expect(revoked.status).toBe(401);
  });

  test("repeated failed logins are rate limited", async () => {
    const { gateway } = await setup();
    for (let i = 0; i < 10; i += 1) {
      const attempt = await gateway.fetch(
        json("/v1/auth/login", { email: "ali@example.com", password: "wrong" }),
      );
      expect(attempt.status).toBe(401);
    }
    const blocked = await gateway.fetch(
      json("/v1/auth/login", { email: "ali@example.com", password: "correct horse" }),
    );
    expect(blocked.status).toBe(429);
  });

  test("login is unavailable without an account store", async () => {
    const gateway = createGateway({
      keys: new Map([["key-a", "tenant-a"]]),
      provider: new FakeProvider([{ text: "hi" }]),
    });
    const response = await gateway.fetch(
      json("/v1/auth/login", { email: "a@example.com", password: "whatever" }),
    );
    expect(response.status).toBe(503);
  });

  test("a CloudProvider client uses the session access token and records usage for that tenant", async () => {
    const { gateway } = await setup();
    const session = await login(gateway);
    const fetchViaGateway = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(String(input), {
        method: init?.method,
        headers: init?.headers,
        body: init?.body,
        signal: init?.signal,
      });
      return gateway.fetch(req);
    }) as unknown as typeof fetch;
    const client = new CloudProvider({
      baseUrl: "http://gateway.test",
      apiKey: session.accessToken,
      fetch: fetchViaGateway,
    });
    const answer = await client.chat({
      model: "kia-chat",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.value.content).toBe("hello from the model");
    const me = await client.health();
    expect(me).toEqual({ ok: true, value: { ok: true, version: "test" } });
  });

  test("email verification sends one link, confirms once, and shows on /v1/auth/me", async () => {
    const { gateway, mailer } = await setup();
    const session = await login(gateway);
    const before = await gateway.fetch(
      new Request("http://gateway.test/v1/auth/me", {
        headers: { authorization: `Bearer ${session.accessToken}` },
      }),
    );
    expect(await before.json()).toMatchObject({ user: { emailVerified: false } });

    const request = await gateway.fetch(
      json("/v1/auth/verify/request", { email: "Ali@Example.com" }),
    );
    expect(request.status).toBe(200);
    expect(await request.json()).toEqual({ ok: true });
    expect(mailer.messages).toHaveLength(1);
    const message = mailer.messages[0];
    expect(message?.to).toBe("ali@example.com");
    const link = /https:\/\/cloud\.kia\.test\/verify-email\?token=([A-Za-z0-9_-]+)/.exec(
      message?.text ?? "",
    );
    expect(link).not.toBeNull();
    const token = link?.[1] ?? "";
    expect(token.startsWith("kev_")).toBe(true);

    const confirm = await gateway.fetch(json("/v1/auth/verify/confirm", { token }));
    expect(confirm.status).toBe(200);
    expect(await confirm.json()).toMatchObject({
      ok: true,
      user: { email: "ali@example.com", emailVerified: true },
    });
    const after = await gateway.fetch(
      new Request("http://gateway.test/v1/auth/me", {
        headers: { authorization: `Bearer ${session.accessToken}` },
      }),
    );
    expect(await after.json()).toMatchObject({ user: { emailVerified: true } });

    const again = await gateway.fetch(json("/v1/auth/verify/confirm", { token }));
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: { code: "invalid_token" } });
    const bad = await gateway.fetch(json("/v1/auth/verify/confirm", { token: "kev_not-a-token" }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "invalid_token" } });

    // A verified account gets no more verification mail.
    const second = await gateway.fetch(
      json("/v1/auth/verify/request", { email: "ali@example.com" }),
    );
    expect(second.status).toBe(200);
    expect(mailer.messages).toHaveLength(1);
  });

  test("unknown emails get the same answer and mail requests are rate limited", async () => {
    const { gateway, mailer } = await setup();
    const verify = await gateway.fetch(
      json("/v1/auth/verify/request", { email: "nobody@example.com" }),
    );
    expect(verify.status).toBe(200);
    expect(await verify.json()).toEqual({ ok: true });
    const forgot = await gateway.fetch(
      json("/v1/auth/password/forgot", { email: "nobody@example.com" }),
    );
    expect(forgot.status).toBe(200);
    expect(await forgot.json()).toEqual({ ok: true });
    expect(mailer.messages).toHaveLength(0);

    for (let i = 0; i < 3; i += 1) {
      const attempt = await gateway.fetch(
        json("/v1/auth/password/forgot", { email: "ali@example.com" }),
      );
      expect(attempt.status).toBe(200);
    }
    expect(mailer.messages).toHaveLength(3);
    const blocked = await gateway.fetch(
      json("/v1/auth/password/forgot", { email: "ali@example.com" }),
    );
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: { code: "rate_limited" } });

    const missing = await gateway.fetch(json("/v1/auth/verify/request", {}));
    expect(missing.status).toBe(400);
  });

  test("password reset changes the password and ends every device session", async () => {
    const { gateway, mailer } = await setup();
    const session = await login(gateway);
    const forgot = await gateway.fetch(
      json("/v1/auth/password/forgot", { email: "ali@example.com" }),
    );
    expect(forgot.status).toBe(200);
    expect(mailer.messages).toHaveLength(1);
    expect(mailer.messages[0]?.subject).toContain("Reset");
    const token =
      /https:\/\/cloud\.kia\.test\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(
        mailer.messages[0]?.text ?? "",
      )?.[1] ?? "";
    expect(token.startsWith("krp_")).toBe(true);

    const weak = await gateway.fetch(json("/v1/auth/password/reset", { token, password: "short" }));
    expect(weak.status).toBe(400);
    expect(await weak.json()).toMatchObject({ error: { code: "weak_password" } });
    const bad = await gateway.fetch(
      json("/v1/auth/password/reset", { token: "krp_wrong", password: "new long password" }),
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "invalid_token" } });

    const reset = await gateway.fetch(
      json("/v1/auth/password/reset", { token, password: "new long password" }),
    );
    expect(reset.status).toBe(200);
    expect(await reset.json()).toEqual({ ok: true });

    // Old sessions stop working.
    const oldAccess = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${session.accessToken}` },
      }),
    );
    expect(oldAccess.status).toBe(401);
    const oldRefresh = await gateway.fetch(
      json("/v1/auth/refresh", { refreshToken: session.refreshToken }),
    );
    expect(oldRefresh.status).toBe(401);

    // The old password fails and the new one works.
    const oldLogin = await gateway.fetch(
      json("/v1/auth/login", { email: "ali@example.com", password: "correct horse" }),
    );
    expect(oldLogin.status).toBe(401);
    const newLogin = await gateway.fetch(
      json("/v1/auth/login", { email: "ali@example.com", password: "new long password" }),
    );
    expect(newLogin.status).toBe(200);

    const reused = await gateway.fetch(
      json("/v1/auth/password/reset", { token, password: "another long password" }),
    );
    expect(reused.status).toBe(400);
    expect(await reused.json()).toMatchObject({ error: { code: "invalid_token" } });
    const missing = await gateway.fetch(json("/v1/auth/password/reset", { token }));
    expect(missing.status).toBe(400);
  });

  test("account email routes are unavailable without an account store", async () => {
    const gateway = createGateway({
      keys: new Map([["key-a", "tenant-a"]]),
      provider: new FakeProvider([{ text: "hi" }]),
    });
    for (const path of [
      "/v1/auth/verify/request",
      "/v1/auth/verify/confirm",
      "/v1/auth/password/forgot",
      "/v1/auth/password/reset",
    ]) {
      const response = await gateway.fetch(json(path, { email: "a@example.com", token: "t" }));
      expect(response.status).toBe(503);
    }
  });

  test("a signed-in session can create, list, and revoke API keys", async () => {
    const { gateway } = await setup();
    const session = await login(gateway);
    const authz = { authorization: `Bearer ${session.accessToken}` };

    const created = await gateway.fetch(
      json("/v1/auth/keys", { label: "laptop-cli" }, session.accessToken),
    );
    expect(created.status).toBe(200);
    const body = (await created.json()) as {
      key: string;
      apiKey: { id: string; label: string; createdAt: string };
    };
    expect(body.key.startsWith("kia_")).toBe(true);
    expect(body.apiKey).toMatchObject({ label: "laptop-cli" });
    expect(body.apiKey.id).toBeTruthy();

    // The new key works on model endpoints.
    const withKey = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${body.key}` },
      }),
    );
    expect(withKey.status).toBe(200);

    const listed = await gateway.fetch(
      new Request("http://gateway.test/v1/auth/keys", { headers: authz }),
    );
    expect(listed.status).toBe(200);
    const listBody = (await listed.json()) as {
      keys: Array<{ id: string; label: string; revokedAt: string | null }>;
    };
    expect(listBody.keys).toHaveLength(1);
    expect(listBody.keys[0]).toMatchObject({
      id: body.apiKey.id,
      label: "laptop-cli",
      revokedAt: null,
    });
    expect(JSON.stringify(listBody)).not.toContain(body.key);

    // An API key cannot manage keys; only a sign-in session can.
    const byKey = await gateway.fetch(json("/v1/auth/keys", {}, body.key));
    expect(byKey.status).toBe(403);
    expect(await byKey.json()).toMatchObject({ error: { code: "forbidden" } });

    const revoked = await gateway.fetch(
      new Request(`http://gateway.test/v1/auth/keys/${body.apiKey.id}`, {
        method: "DELETE",
        headers: authz,
      }),
    );
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ ok: true, revoked: true });
    const afterRevoke = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${body.key}` },
      }),
    );
    expect(afterRevoke.status).toBe(401);

    const again = await gateway.fetch(
      new Request(`http://gateway.test/v1/auth/keys/${body.apiKey.id}`, {
        method: "DELETE",
        headers: authz,
      }),
    );
    expect(await again.json()).toEqual({ ok: true, revoked: false });
  });

  test("API key routes refuse platform keys and bad input", async () => {
    const { gateway } = await setup();
    const platform = await gateway.fetch(
      new Request("http://gateway.test/v1/auth/keys", {
        headers: { authorization: "Bearer platform-key" },
      }),
    );
    expect(platform.status).toBe(403);

    const session = await login(gateway);
    const badLabel = await gateway.fetch(json("/v1/auth/keys", { label: 42 }, session.accessToken));
    expect(badLabel.status).toBe(400);

    const defaultLabel = await gateway.fetch(json("/v1/auth/keys", {}, session.accessToken));
    expect(defaultLabel.status).toBe(200);
    expect(await defaultLabel.json()).toMatchObject({ apiKey: { label: "API key" } });

    const wrongMethod = await gateway.fetch(json("/v1/auth/keys", {}, session.accessToken, "PUT"));
    expect(wrongMethod.status).toBe(405);
    const wrongKeyMethod = await gateway.fetch(
      json("/v1/auth/keys/some-id", {}, session.accessToken, "POST"),
    );
    expect(wrongKeyMethod.status).toBe(405);
  });
});
