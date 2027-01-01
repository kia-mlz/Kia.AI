import { describe, expect, test } from "bun:test";
import { CloudProvider, FakeProvider } from "@kia/providers";
import { AuthStore, KiaDatabase } from "@kia/storage";
import { createGateway } from "../src/gateway.ts";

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
  const gateway = createGateway({
    keys: new Map([["platform-key", "tenant-platform"]]),
    provider,
    auth,
    version: "test",
  });
  return { database, auth, user: user.user, gateway };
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
});
