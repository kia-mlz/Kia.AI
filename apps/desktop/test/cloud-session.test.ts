import { describe, expect, test } from "bun:test";
import { FakeProvider } from "@kia/providers";
import { AuthStore, KiaDatabase } from "@kia/storage";
import { createGateway } from "../../cloud-api/src/gateway.ts";
import { AccountError, CloudSession, CloudSessionProvider } from "../cloud-session.ts";

async function setup() {
  const database = KiaDatabase.open({ path: ":memory:" });
  database.migrate();
  const auth = new AuthStore(database);
  const created = await auth.createUser({
    tenantId: "home",
    email: "ali@example.com",
    password: "correct horse",
  });
  if (!created.ok) throw new Error("user setup failed");
  const provider = new FakeProvider([{ text: "hello from the cloud" }], {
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
  const gateway = createGateway({ keys: new Map(), provider, auth, version: "test" });
  const fetchViaGateway = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(String(input), {
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
      signal: init?.signal,
    });
    return gateway.fetch(request);
  }) as unknown as typeof fetch;
  const session = new CloudSession({ baseUrl: "http://gateway.test", fetch: fetchViaGateway });
  return { auth, user: created.user, gateway, fetchViaGateway, session };
}

async function expectAccountError(promise: Promise<unknown>, code: string) {
  try {
    await promise;
    throw new Error("expected an AccountError");
  } catch (cause) {
    expect(cause).toBeInstanceOf(AccountError);
    if (cause instanceof AccountError) expect(cause.code).toBe(code);
  }
}

describe("desktop cloud session", () => {
  test("sign in stores the account and the provider uses the session token", async () => {
    const { session } = await setup();
    await expectAccountError(
      session.signIn({ email: "ali@example.com", password: "wrong password" }),
      "unauthorized",
    );
    expect(session.accountState().signedIn).toBe(false);

    const state = await session.signIn({ email: "ali@example.com", password: "correct horse" });
    expect(state.signedIn).toBe(true);
    expect(state.user).toMatchObject({ email: "ali@example.com", tenantId: "home" });
    expect(state.sessionId).toBeTruthy();

    const provider = new CloudSessionProvider(session);
    const models = await provider.listModels();
    expect(models.ok).toBe(true);
    if (models.ok) expect(models.value.map((model) => model.id)).toContain("kia-chat");
    const answer = await provider.chat({
      model: "kia-chat",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.value.content).toBe("hello from the cloud");
    const health = await provider.health();
    expect(health.ok).toBe(true);
  });

  test("an expired access token is refreshed before the call", async () => {
    const { session } = await setup();
    await session.signIn({ email: "ali@example.com", password: "correct horse" });
    const internals = session as unknown as {
      tokens: { accessToken: string; accessExpiresAt: string } | null;
    };
    const oldAccess = internals.tokens?.accessToken ?? "";
    if (internals.tokens)
      internals.tokens.accessExpiresAt = new Date(Date.now() - 1_000).toISOString();

    const provider = new CloudSessionProvider(session);
    const models = await provider.listModels();
    expect(models.ok).toBe(true);
    expect(internals.tokens?.accessToken).toBeTruthy();
    expect(internals.tokens?.accessToken).not.toBe(oldAccess);
    expect(session.accountState().signedIn).toBe(true);
  });

  test("lists device sessions and revokes another device", async () => {
    const { session: laptop, fetchViaGateway } = await setup();
    await laptop.signIn({
      email: "ali@example.com",
      password: "correct horse",
      deviceName: "MacBook",
    });
    const phone = new CloudSession({ baseUrl: laptop.baseUrl, fetch: fetchViaGateway });
    await phone.signIn({
      email: "ali@example.com",
      password: "correct horse",
      deviceName: "Phone",
    });

    const sessions = await laptop.listSessions();
    expect(sessions).toHaveLength(2);
    expect(sessions.find((item) => item.current)?.deviceName).toBe("MacBook");
    const phoneSession = sessions.find((item) => item.deviceName === "Phone");
    expect(phoneSession).toBeDefined();
    if (!phoneSession) return;

    expect(await laptop.revokeSession(phoneSession.id)).toBe(true);
    await expectAccountError(phone.me(), "unauthorized");
  });

  test("sign out clears the session and no token is used afterwards", async () => {
    const { session } = await setup();
    await session.signIn({ email: "ali@example.com", password: "correct horse" });
    await session.signOut();
    expect(session.accountState()).toEqual({ signedIn: false, user: null, sessionId: null });
    await expectAccountError(session.listSessions(), "unauthorized");

    const provider = new CloudSessionProvider(session);
    const models = await provider.listModels();
    expect(models.ok).toBe(false);
    if (!models.ok) expect(models.error.code).toBe("unauthorized");
  });

  test("creates, lists, and revokes an API key through the session", async () => {
    const { session, gateway } = await setup();
    await session.signIn({ email: "ali@example.com", password: "correct horse" });
    expect(await session.listApiKeys()).toHaveLength(0);

    const created = await session.createApiKey({ label: "laptop-cli" });
    expect(created.key.startsWith("kia_")).toBe(true);
    expect(created.record.label).toBe("laptop-cli");

    const listed = await session.listApiKeys();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: created.record.id,
      label: "laptop-cli",
      revokedAt: null,
    });
    expect(JSON.stringify(listed)).not.toContain(created.key);

    const withKey = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${created.key}` },
      }),
    );
    expect(withKey.status).toBe(200);

    expect(await session.revokeApiKey(created.record.id)).toBe(true);
    const afterRevoke = await gateway.fetch(
      new Request("http://gateway.test/v1/models", {
        headers: { authorization: `Bearer ${created.key}` },
      }),
    );
    expect(afterRevoke.status).toBe(401);
    expect(await session.revokeApiKey("missing-key")).toBe(false);
  });

  test("requests verification and password reset links without a session", async () => {
    const { session } = await setup();
    await session.requestEmailVerification("ali@example.com");
    await session.requestEmailVerification("nobody@example.com");
    await session.requestPasswordReset("nobody@example.com");
    await session.requestPasswordReset("ali@example.com");
    await session.requestPasswordReset("ali@example.com");
    // Three link requests per email per 15 minutes, shared by both kinds.
    await expectAccountError(session.requestEmailVerification("ali@example.com"), "rate_limited");
  });
});
