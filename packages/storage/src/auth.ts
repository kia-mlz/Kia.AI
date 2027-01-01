import { createHash, randomBytes } from "node:crypto";
import type { KiaDatabase } from "./database.ts";

export interface AuthUser {
  id: string;
  tenantId: string;
  email: string;
  createdAt: string;
  emailVerifiedAt: string | null;
}

export interface AuthApiKeyRecord {
  id: string;
  userId: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface AuthSessionRecord {
  id: string;
  tenantId: string;
  userId: string;
  deviceName: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

export interface IssuedSession {
  session: AuthSessionRecord;
  accessToken: string;
  accessExpiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
}

export interface Identity {
  tenantId: string;
  userId: string;
  /** Present when the caller used a login session access token. */
  sessionId?: string;
  /** Present when the caller used an API key. */
  keyId?: string;
}

export type CreateUserError = "invalid_email" | "weak_password" | "email_taken";
export type IssueError = "user_not_found" | "invalid_refresh" | "invalid";
export type OneTimeError = "invalid" | "expired" | "weak_password";

export const DEFAULT_ACCESS_TTL_MS = 15 * 60_000;
export const DEFAULT_REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
export const DEFAULT_VERIFY_TTL_MS = 24 * 60 * 60_000;
export const DEFAULT_RESET_TTL_MS = 30 * 60_000;
const MIN_PASSWORD_LENGTH = 8;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function randomToken(prefix: string): string {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

interface UserRow {
  id: string;
  tenant_id: string;
  email: string;
  password_hash: string;
  created_at: string;
  email_verified_at: string | null;
}

interface ApiKeyRow {
  id: string;
  tenant_id: string;
  user_id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

interface SessionRow {
  id: string;
  tenant_id: string;
  user_id: string;
  device_name: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
}

interface OneTimeTokenRow {
  id: string;
  user_id: string;
  kind: "verify_email" | "reset_password";
  expires_at: string;
  used_at: string | null;
}

function toUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    email: row.email,
    createdAt: row.created_at,
    emailVerifiedAt: row.email_verified_at ?? null,
  };
}

function toSession(row: SessionRow): AuthSessionRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    deviceName: row.device_name,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

/**
 * Account and session state for the cloud gateway: users with hashed
 * passwords (Argon2id via Bun), hashed API keys, hashed short-lived access
 * tokens, and rotating refresh tokens per device session.
 *
 * Raw secrets are returned once and never stored. SQLite is the development
 * store; the same interface maps to PostgreSQL in the cloud deployment.
 */
export class AuthStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  async createUser(input: {
    tenantId: string;
    email: string;
    password: string;
  }): Promise<
    { ok: true; user: AuthUser } | { ok: false; error: CreateUserError; message: string }
  > {
    const email = normalizeEmail(input.email);
    const tenantId = input.tenantId.trim();
    if (!EMAIL_PATTERN.test(email) || tenantId.length === 0) {
      return { ok: false, error: "invalid_email", message: "Enter a valid email address." };
    }
    if (input.password.length < MIN_PASSWORD_LENGTH) {
      return {
        ok: false,
        error: "weak_password",
        message: `The password must have at least ${MIN_PASSWORD_LENGTH} characters.`,
      };
    }
    const existing = this.findUserByEmail(email);
    if (existing) {
      return { ok: false, error: "email_taken", message: "This email already has an account." };
    }
    const passwordHash = await Bun.password.hash(input.password, { algorithm: "argon2id" });
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    this.database.db
      .query(
        "INSERT INTO auth_users (id, tenant_id, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, tenantId, email, passwordHash, createdAt);
    return {
      ok: true,
      user: { id, tenantId, email, createdAt, emailVerifiedAt: null },
    };
  }

  findUserByEmail(email: string): AuthUser | undefined {
    const row = this.database.db
      .query<UserRow, [string]>("SELECT * FROM auth_users WHERE email = ?")
      .get(normalizeEmail(email));
    return row ? toUser(row) : undefined;
  }

  getUser(id: string): AuthUser | undefined {
    const row = this.database.db
      .query<UserRow, [string]>("SELECT * FROM auth_users WHERE id = ?")
      .get(id);
    return row ? toUser(row) : undefined;
  }

  async verifyPassword(userId: string, password: string): Promise<boolean> {
    const row = this.database.db
      .query<UserRow, [string]>("SELECT * FROM auth_users WHERE id = ?")
      .get(userId);
    if (!row) return false;
    try {
      return await Bun.password.verify(password, row.password_hash);
    } catch {
      return false;
    }
  }

  /** Create a long-lived API key for scripts or a device. The raw key is returned once. */
  createApiKey(
    userId: string,
    label: string,
  ):
    | { ok: true; id: string; key: string; record: AuthApiKeyRecord }
    | { ok: false; error: IssueError; message: string } {
    const user = this.getUser(userId);
    if (!user) return { ok: false, error: "user_not_found", message: "User not found." };
    const id = crypto.randomUUID();
    const key = randomToken("kia_");
    const createdAt = new Date().toISOString();
    this.database.db
      .query(
        "INSERT INTO auth_api_keys (id, tenant_id, user_id, label, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, user.tenantId, user.id, label, hashToken(key), createdAt);
    return {
      ok: true,
      id,
      key,
      record: { id, userId: user.id, label, createdAt, lastUsedAt: null, revokedAt: null },
    };
  }

  authenticateApiKey(key: string): Identity | undefined {
    const row = this.database.db
      .query<ApiKeyRow, [string]>("SELECT * FROM auth_api_keys WHERE key_hash = ?")
      .get(hashToken(key));
    if (!row || row.revoked_at) return undefined;
    this.database.db
      .query("UPDATE auth_api_keys SET last_used_at = ? WHERE id = ?")
      .run(new Date().toISOString(), row.id);
    return { tenantId: row.tenant_id, userId: row.user_id, keyId: row.id };
  }

  listApiKeys(userId: string): AuthApiKeyRecord[] {
    const rows = this.database.db
      .query<ApiKeyRow, [string]>(
        "SELECT * FROM auth_api_keys WHERE user_id = ? ORDER BY created_at DESC",
      )
      .all(userId);
    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      label: row.label,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
    }));
  }

  revokeApiKey(userId: string, keyId: string): boolean {
    const result = this.database.db
      .query(
        "UPDATE auth_api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
      )
      .run(new Date().toISOString(), keyId, userId);
    return result.changes > 0;
  }

  /** Start a device session: a short-lived access token and a long-lived refresh token. */
  createSession(
    userId: string,
    deviceName = "",
    options: { accessTtlMs?: number; refreshTtlMs?: number } = {},
  ): ({ ok: true } & IssuedSession) | { ok: false; error: IssueError; message: string } {
    const user = this.getUser(userId);
    if (!user) return { ok: false, error: "user_not_found", message: "User not found." };
    const sessionId = crypto.randomUUID();
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const refreshExpiresAt = new Date(
      nowMs + (options.refreshTtlMs ?? DEFAULT_REFRESH_TTL_MS),
    ).toISOString();
    const refreshToken = randomToken("krt_");
    this.database.db
      .query(
        "INSERT INTO auth_sessions (id, tenant_id, user_id, device_name, refresh_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        sessionId,
        user.tenantId,
        user.id,
        deviceName.trim().slice(0, 80),
        hashToken(refreshToken),
        createdAt,
        refreshExpiresAt,
      );
    const access = this.issueAccessToken(sessionId, user.tenantId, user.id, nowMs, options);
    return {
      ok: true,
      session: this.getSession(sessionId) as AuthSessionRecord,
      accessToken: access.token,
      accessExpiresAt: access.expiresAt,
      refreshToken,
      refreshExpiresAt,
    };
  }

  authenticateAccessToken(token: string): Identity | undefined {
    const nowIso = new Date().toISOString();
    const row = this.database.db
      .query<
        { session_id: string; tenant_id: string; user_id: string; expires_at: string },
        [string]
      >("SELECT * FROM auth_access_tokens WHERE token_hash = ?")
      .get(hashToken(token));
    if (!row || row.expires_at <= nowIso) return undefined;
    const session = this.getSession(row.session_id);
    if (!session || session.revokedAt || session.expiresAt <= nowIso) return undefined;
    return { tenantId: row.tenant_id, userId: row.user_id, sessionId: row.session_id };
  }

  /** Rotate the refresh token. The old refresh token stops working. */
  refreshSession(
    refreshToken: string,
    options: { accessTtlMs?: number; refreshTtlMs?: number } = {},
  ): ({ ok: true } & IssuedSession) | { ok: false; error: IssueError; message: string } {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const row = this.database.db
      .query<SessionRow, [string]>("SELECT * FROM auth_sessions WHERE refresh_hash = ?")
      .get(hashToken(refreshToken));
    if (!row || row.revoked_at || row.expires_at <= nowIso) {
      return { ok: false, error: "invalid_refresh", message: "The session is expired or revoked." };
    }
    const nextRefresh = randomToken("krt_");
    const refreshExpiresAt = new Date(
      nowMs + (options.refreshTtlMs ?? DEFAULT_REFRESH_TTL_MS),
    ).toISOString();
    this.database.db
      .query(
        "UPDATE auth_sessions SET refresh_hash = ?, expires_at = ?, last_used_at = ? WHERE id = ?",
      )
      .run(hashToken(nextRefresh), refreshExpiresAt, nowIso, row.id);
    this.database.db.query("DELETE FROM auth_access_tokens WHERE session_id = ?").run(row.id);
    const access = this.issueAccessToken(row.id, row.tenant_id, row.user_id, nowMs, options);
    return {
      ok: true,
      session: this.getSession(row.id) as AuthSessionRecord,
      accessToken: access.token,
      accessExpiresAt: access.expiresAt,
      refreshToken: nextRefresh,
      refreshExpiresAt,
    };
  }

  revokeSessionByRefresh(refreshToken: string): boolean {
    const result = this.database.db
      .query(
        "UPDATE auth_sessions SET revoked_at = ? WHERE refresh_hash = ? AND revoked_at IS NULL",
      )
      .run(new Date().toISOString(), hashToken(refreshToken));
    return result.changes > 0;
  }

  listSessions(userId: string): AuthSessionRecord[] {
    const rows = this.database.db
      .query<SessionRow, [string]>(
        "SELECT * FROM auth_sessions WHERE user_id = ? ORDER BY created_at DESC",
      )
      .all(userId);
    return rows.map(toSession);
  }

  revokeSessionById(userId: string, sessionId: string): boolean {
    const result = this.database.db
      .query(
        "UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
      )
      .run(new Date().toISOString(), sessionId, userId);
    return result.changes > 0;
  }

  /**
   * Create an email verification token. Only the hash is stored; the raw token
   * goes into the email link. A newer token makes older pending ones unusable.
   */
  createEmailVerification(
    userId: string,
    options: { ttlMs?: number } = {},
  ):
    | { ok: true; token: string; expiresAt: string }
    | { ok: false; error: "user_not_found"; message: string } {
    const user = this.getUser(userId);
    if (!user) return { ok: false, error: "user_not_found", message: "User not found." };
    return {
      ok: true,
      ...this.issueOneTimeToken(
        user.id,
        "verify_email",
        "kev_",
        options.ttlMs ?? DEFAULT_VERIFY_TTL_MS,
      ),
    };
  }

  /** Mark the user's email address as verified. A token works only once. */
  verifyEmail(
    token: string,
  ): { ok: true; user: AuthUser } | { ok: false; error: OneTimeError; message: string } {
    const row = this.findOneTimeToken(token, "verify_email");
    if (!row || row.used_at) {
      return { ok: false, error: "invalid", message: "The verification link is not valid." };
    }
    const nowIso = new Date().toISOString();
    if (row.expires_at <= nowIso) {
      return { ok: false, error: "expired", message: "The verification link has expired." };
    }
    const user = this.getUser(row.user_id);
    if (!user) {
      return { ok: false, error: "invalid", message: "The verification link is not valid." };
    }
    this.database.db
      .query("UPDATE auth_users SET email_verified_at = ? WHERE id = ?")
      .run(nowIso, user.id);
    this.database.db
      .query("UPDATE auth_one_time_tokens SET used_at = ? WHERE id = ?")
      .run(nowIso, row.id);
    return { ok: true, user: { ...user, emailVerifiedAt: nowIso } };
  }

  /** Create a password reset token for the account with this email address. */
  createPasswordReset(
    email: string,
    options: { ttlMs?: number } = {},
  ):
    | { ok: true; userId: string; token: string; expiresAt: string }
    | { ok: false; error: "user_not_found"; message: string } {
    const user = this.findUserByEmail(email);
    if (!user) return { ok: false, error: "user_not_found", message: "User not found." };
    return {
      ok: true,
      userId: user.id,
      ...this.issueOneTimeToken(
        user.id,
        "reset_password",
        "krp_",
        options.ttlMs ?? DEFAULT_RESET_TTL_MS,
      ),
    };
  }

  /**
   * Set a new password from a reset token. All device sessions of the account
   * are revoked, so every device must sign in again.
   */
  async resetPassword(
    token: string,
    newPassword: string,
  ): Promise<{ ok: true; userId: string } | { ok: false; error: OneTimeError; message: string }> {
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return {
        ok: false,
        error: "weak_password",
        message: `The password must have at least ${MIN_PASSWORD_LENGTH} characters.`,
      };
    }
    const row = this.findOneTimeToken(token, "reset_password");
    if (!row || row.used_at) {
      return { ok: false, error: "invalid", message: "The reset link is not valid." };
    }
    const nowIso = new Date().toISOString();
    if (row.expires_at <= nowIso) {
      return { ok: false, error: "expired", message: "The reset link has expired." };
    }
    const user = this.getUser(row.user_id);
    if (!user) {
      return { ok: false, error: "invalid", message: "The reset link is not valid." };
    }
    const passwordHash = await Bun.password.hash(newPassword, { algorithm: "argon2id" });
    this.database.db
      .query("UPDATE auth_users SET password_hash = ? WHERE id = ?")
      .run(passwordHash, user.id);
    this.database.db
      .query(
        "UPDATE auth_one_time_tokens SET used_at = ? WHERE user_id = ? AND kind = 'reset_password' AND used_at IS NULL",
      )
      .run(nowIso, user.id);
    this.database.db
      .query("UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
      .run(nowIso, user.id);
    this.database.db.query("DELETE FROM auth_access_tokens WHERE user_id = ?").run(user.id);
    return { ok: true, userId: user.id };
  }

  private issueOneTimeToken(
    userId: string,
    kind: "verify_email" | "reset_password",
    prefix: string,
    ttlMs: number,
  ): { token: string; expiresAt: string } {
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const token = randomToken(prefix);
    this.database.db
      .query(
        "UPDATE auth_one_time_tokens SET used_at = ? WHERE user_id = ? AND kind = ? AND used_at IS NULL",
      )
      .run(createdAt, userId, kind);
    this.database.db
      .query(
        "INSERT INTO auth_one_time_tokens (id, user_id, kind, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(crypto.randomUUID(), userId, kind, hashToken(token), createdAt, expiresAt);
    return { token, expiresAt };
  }

  private findOneTimeToken(
    token: string,
    kind: "verify_email" | "reset_password",
  ): OneTimeTokenRow | undefined {
    return (
      this.database.db
        .query<OneTimeTokenRow, [string, string]>(
          "SELECT * FROM auth_one_time_tokens WHERE token_hash = ? AND kind = ?",
        )
        .get(hashToken(token), kind) ?? undefined
    );
  }

  private getSession(sessionId: string): AuthSessionRecord | undefined {
    const row = this.database.db
      .query<SessionRow, [string]>("SELECT * FROM auth_sessions WHERE id = ?")
      .get(sessionId);
    return row ? toSession(row) : undefined;
  }

  private issueAccessToken(
    sessionId: string,
    tenantId: string,
    userId: string,
    nowMs: number,
    options: { accessTtlMs?: number },
  ): { token: string; expiresAt: string } {
    const token = randomToken("kat_");
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(
      nowMs + (options.accessTtlMs ?? DEFAULT_ACCESS_TTL_MS),
    ).toISOString();
    this.database.db
      .query(
        "INSERT INTO auth_access_tokens (token_hash, session_id, tenant_id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(hashToken(token), sessionId, tenantId, userId, createdAt, expiresAt);
    return { token, expiresAt };
  }
}
