import { describe, expect, test } from "bun:test";
import { AuthStore, KiaDatabase } from "../src/index.ts";

function setup() {
  const database = KiaDatabase.open({ path: ":memory:" });
  database.migrate();
  return { database, auth: new AuthStore(database) };
}

describe("AuthStore", () => {
  test("creates users with hashed passwords and validates input", async () => {
    const { database, auth } = setup();
    const bad = await auth.createUser({
      tenantId: "t1",
      email: "not-an-email",
      password: "longenough",
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toBe("invalid_email");

    const weak = await auth.createUser({
      tenantId: "t1",
      email: "a@example.com",
      password: "short",
    });
    expect(weak.ok).toBe(false);
    if (!weak.ok) expect(weak.error).toBe("weak_password");

    const first = await auth.createUser({
      tenantId: "t1",
      email: "User@Example.com",
      password: "correct horse",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.user.email).toBe("user@example.com");

    const row = database.db
      .query<{ password_hash: string }, []>("SELECT password_hash FROM auth_users")
      .get();
    expect(row?.password_hash).toBeTruthy();
    expect(row?.password_hash).not.toContain("correct horse");

    const duplicate = await auth.createUser({
      tenantId: "t2",
      email: "user@example.com",
      password: "another long password",
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error).toBe("email_taken");
  });

  test("verifies passwords", async () => {
    const { auth } = setup();
    const created = await auth.createUser({
      tenantId: "t1",
      email: "u@example.com",
      password: "good password",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(await auth.verifyPassword(created.user.id, "good password")).toBe(true);
    expect(await auth.verifyPassword(created.user.id, "wrong password")).toBe(false);
    expect(await auth.verifyPassword("missing", "good password")).toBe(false);
  });

  test("API keys are returned once, stored hashed, and can be revoked", async () => {
    const { database, auth } = setup();
    const created = await auth.createUser({
      tenantId: "t1",
      email: "k@example.com",
      password: "good password",
    });
    if (!created.ok) return;
    const key = auth.createApiKey(created.user.id, "laptop");
    expect(key.ok).toBe(true);
    if (!key.ok) return;
    expect(key.key.startsWith("kia_")).toBe(true);

    const row = database.db
      .query<{ key_hash: string }, []>("SELECT key_hash FROM auth_api_keys")
      .get();
    expect(row?.key_hash).not.toContain(key.key);

    expect(auth.authenticateApiKey(key.key)).toEqual({
      tenantId: "t1",
      userId: created.user.id,
      keyId: key.id,
    });
    expect(auth.authenticateApiKey("kia_wrong")).toBeUndefined();

    const listed = auth.listApiKeys(created.user.id);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.label).toBe("laptop");
    expect(listed[0]?.lastUsedAt).toBeTruthy();
    expect(JSON.stringify(listed)).not.toContain(key.key);

    expect(auth.revokeApiKey(created.user.id, key.id)).toBe(true);
    expect(auth.authenticateApiKey(key.key)).toBeUndefined();
    expect(auth.revokeApiKey(created.user.id, key.id)).toBe(false);
    expect(auth.revokeApiKey("other-user", key.id)).toBe(false);
  });

  test("sessions issue short-lived access tokens and rotate refresh tokens", async () => {
    const { auth } = setup();
    const created = await auth.createUser({
      tenantId: "t1",
      email: "s@example.com",
      password: "good password",
    });
    if (!created.ok) return;
    const issued = auth.createSession(created.user.id, "MacBook");
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(issued.accessToken.startsWith("kat_")).toBe(true);
    expect(issued.refreshToken.startsWith("krt_")).toBe(true);
    expect(issued.session.deviceName).toBe("MacBook");

    expect(auth.authenticateAccessToken(issued.accessToken)).toEqual({
      tenantId: "t1",
      userId: created.user.id,
      sessionId: issued.session.id,
    });

    // Refresh rotates: old refresh token and old access token stop working.
    const refreshed = auth.refreshSession(issued.refreshToken);
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect(refreshed.refreshToken).not.toBe(issued.refreshToken);
    expect(refreshed.accessToken).not.toBe(issued.accessToken);
    expect(auth.refreshSession(issued.refreshToken).ok).toBe(false);
    expect(auth.authenticateAccessToken(issued.accessToken)).toBeUndefined();
    expect(auth.authenticateAccessToken(refreshed.accessToken)).toBeTruthy();

    // Logout revokes the whole session.
    expect(auth.revokeSessionByRefresh(refreshed.refreshToken)).toBe(true);
    expect(auth.authenticateAccessToken(refreshed.accessToken)).toBeUndefined();
    expect(auth.refreshSession(refreshed.refreshToken).ok).toBe(false);
  });

  test("expired access and refresh tokens are refused", async () => {
    const { auth } = setup();
    const created = await auth.createUser({
      tenantId: "t1",
      email: "e@example.com",
      password: "good password",
    });
    if (!created.ok) return;
    const shortAccess = auth.createSession(created.user.id, "phone", { accessTtlMs: -1_000 });
    if (!shortAccess.ok) return;
    expect(auth.authenticateAccessToken(shortAccess.accessToken)).toBeUndefined();

    const shortRefresh = auth.createSession(created.user.id, "phone", { refreshTtlMs: -1_000 });
    if (!shortRefresh.ok) return;
    expect(auth.refreshSession(shortRefresh.refreshToken).ok).toBe(false);
  });

  test("lists sessions for one user and revokes by id", async () => {
    const { auth } = setup();
    const first = await auth.createUser({
      tenantId: "t1",
      email: "one@example.com",
      password: "good password",
    });
    const second = await auth.createUser({
      tenantId: "t2",
      email: "two@example.com",
      password: "good password",
    });
    if (!first.ok || !second.ok) return;
    const a = auth.createSession(first.user.id, "laptop");
    const b = auth.createSession(second.user.id, "desktop");
    if (!a.ok || !b.ok) return;

    expect(auth.listSessions(first.user.id).map((s) => s.id)).toEqual([a.session.id]);
    expect(auth.revokeSessionById(second.user.id, a.session.id)).toBe(false);
    expect(auth.revokeSessionById(first.user.id, a.session.id)).toBe(true);
    expect(auth.authenticateAccessToken(a.accessToken)).toBeUndefined();
    expect(auth.authenticateAccessToken(b.accessToken)).toBeTruthy();
  });

  test("email verification stores a hashed token, works once, and can expire", async () => {
    const { database, auth } = setup();
    const created = await auth.createUser({
      tenantId: "t1",
      email: "v@example.com",
      password: "good password",
    });
    if (!created.ok) return;
    expect(created.user.emailVerifiedAt).toBeNull();

    const first = auth.createEmailVerification(created.user.id);
    const newer = auth.createEmailVerification(created.user.id);
    expect(first.ok && newer.ok).toBe(true);
    if (!first.ok || !newer.ok) return;
    expect(first.token.startsWith("kev_")).toBe(true);
    expect(first.token).not.toBe(newer.token);

    const stored = database.db
      .query<{ token_hash: string }, []>("SELECT token_hash FROM auth_one_time_tokens")
      .all();
    expect(JSON.stringify(stored)).not.toContain(newer.token);

    // A newer link makes the older pending one unusable.
    const old = auth.verifyEmail(first.token);
    expect(old.ok).toBe(false);
    if (!old.ok) expect(old.error).toBe("invalid");

    const verified = auth.verifyEmail(newer.token);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.user.emailVerifiedAt).toBeTruthy();
    expect(auth.getUser(created.user.id)?.emailVerifiedAt).toBeTruthy();

    const reused = auth.verifyEmail(newer.token);
    expect(reused.ok).toBe(false);
    if (!reused.ok) expect(reused.error).toBe("invalid");
    expect(auth.verifyEmail("kev_wrong").ok).toBe(false);

    const expired = auth.createEmailVerification(created.user.id, { ttlMs: -1_000 });
    if (!expired.ok) return;
    const late = auth.verifyEmail(expired.token);
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.error).toBe("expired");
    expect(auth.createEmailVerification("missing").ok).toBe(false);
  });

  test("password reset sets a new password, revokes sessions, and is single use", async () => {
    const { auth } = setup();
    const created = await auth.createUser({
      tenantId: "t1",
      email: "r@example.com",
      password: "old password",
    });
    if (!created.ok) return;
    const session = auth.createSession(created.user.id, "laptop");
    if (!session.ok) return;

    expect(auth.createPasswordReset("nobody@example.com").ok).toBe(false);
    const reset = auth.createPasswordReset("R@Example.com");
    expect(reset.ok).toBe(true);
    if (!reset.ok) return;
    expect(reset.token.startsWith("krp_")).toBe(true);

    // A short password does not consume the token.
    const weak = await auth.resetPassword(reset.token, "short");
    expect(weak.ok).toBe(false);
    if (!weak.ok) expect(weak.error).toBe("weak_password");
    const wrong = await auth.resetPassword("krp_wrong", "new long password");
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error).toBe("invalid");

    const done = await auth.resetPassword(reset.token, "new long password");
    expect(done.ok).toBe(true);
    expect(await auth.verifyPassword(created.user.id, "new long password")).toBe(true);
    expect(await auth.verifyPassword(created.user.id, "old password")).toBe(false);

    // Every device session ends after a password reset.
    expect(auth.authenticateAccessToken(session.accessToken)).toBeUndefined();
    expect(auth.refreshSession(session.refreshToken).ok).toBe(false);

    const reused = await auth.resetPassword(reset.token, "another long password");
    expect(reused.ok).toBe(false);
    if (!reused.ok) expect(reused.error).toBe("invalid");

    const expired = auth.createPasswordReset("r@example.com", { ttlMs: -1_000 });
    if (!expired.ok) return;
    const late = await auth.resetPassword(expired.token, "another long password");
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.error).toBe("expired");
  });
});
