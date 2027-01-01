/**
 * Desktop account session against the Kia.AI cloud API gateway.
 *
 * Tokens live in memory only: nothing is written to disk (OS keychain storage
 * is not wired yet, so a restart signs the user out). Short-lived access tokens
 * are refreshed automatically with the rotating refresh token.
 */
import {
  type ChatMessage,
  type ChatRequest,
  CloudProvider,
  type EmbeddingProvider,
  type EmbedRequest,
  estimateTokens,
  type ModelInfo,
  type ModelProvider,
  type ProviderError,
  type ProviderHealth,
  type StreamEvent,
} from "@kia/providers";
import type { Result } from "@kia/shared";

export interface AccountUser {
  id: string;
  email: string;
  tenantId: string;
  emailVerified: boolean;
}

export interface DeviceSession {
  id: string;
  deviceName: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  current: boolean;
}

export interface AccountState {
  signedIn: boolean;
  user: AccountUser | null;
  sessionId: string | null;
}

export interface ApiKeyRecord {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export class AccountError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "AccountError";
    this.code = code;
    this.status = status;
  }
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: string;
  refreshExpiresAt: string;
  user: AccountUser;
  sessionId: string;
}

interface ApiResult {
  status: number;
  data: Record<string, unknown>;
}

const REFRESH_MARGIN_MS = 30_000;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseUser(raw: unknown): AccountUser | null {
  if (raw === null || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const id = text(item.id);
  const email = text(item.email);
  if (id.length === 0 || email.length === 0) return null;
  return {
    id,
    email,
    tenantId: text(item.tenantId),
    emailVerified: item.emailVerified === true,
  };
}

function errorFrom(result: ApiResult): AccountError {
  const raw = result.data.error;
  const detail = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const code = text(detail.code) || "error";
  const message = text(detail.message) || `HTTP ${result.status}`;
  return new AccountError(code, message, result.status);
}

export class CloudSession {
  readonly baseUrl: string;
  readonly fetchImpl: typeof fetch;
  private tokens: Tokens | null = null;
  private refreshing: Promise<boolean> | null = null;

  constructor(options: { baseUrl: string; fetch?: typeof fetch }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  accountState(): AccountState {
    return {
      signedIn: this.tokens !== null,
      user: this.tokens?.user ?? null,
      sessionId: this.tokens?.sessionId ?? null,
    };
  }

  async signIn(input: {
    email: string;
    password: string;
    deviceName?: string;
  }): Promise<AccountState> {
    const result = await this.request("POST", "/v1/auth/login", {
      body: {
        email: input.email,
        password: input.password,
        deviceName: input.deviceName ?? "KiaDot desktop",
      },
    });
    if (result.status !== 200) throw errorFrom(result);
    const user = parseUser(result.data.user);
    const session = result.data.session;
    const sessionId =
      session !== null && typeof session === "object"
        ? text((session as Record<string, unknown>).id)
        : "";
    if (!user || sessionId.length === 0) {
      throw new AccountError(
        "bad_response",
        "The cloud API sent an unexpected sign-in answer.",
        502,
      );
    }
    this.tokens = {
      accessToken: text(result.data.accessToken),
      refreshToken: text(result.data.refreshToken),
      accessExpiresAt: text(result.data.accessExpiresAt),
      refreshExpiresAt: text(result.data.refreshExpiresAt),
      user,
      sessionId,
    };
    return this.accountState();
  }

  /** Return a usable access token, refreshing it shortly before it expires. */
  async ensureAccessToken(): Promise<string | undefined> {
    if (!this.tokens) return undefined;
    const expiresMs = Date.parse(this.tokens.accessExpiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs - Date.now() > REFRESH_MARGIN_MS) {
      return this.tokens.accessToken;
    }
    if (await this.refresh()) return this.tokens?.accessToken ?? undefined;
    return this.tokens?.accessToken;
  }

  async signOut(): Promise<void> {
    const refreshToken = this.tokens?.refreshToken;
    this.tokens = null;
    if (!refreshToken) return;
    await this.request("POST", "/v1/auth/logout", { body: { refreshToken } }).catch(() => {});
  }

  /** Read the signed-in account again (updates the email verification flag). */
  async me(): Promise<AccountUser | null> {
    const data = await this.authorized("GET", "/v1/auth/me");
    const user = parseUser(data.user);
    if (user && this.tokens) this.tokens.user = user;
    return user;
  }

  async listSessions(): Promise<DeviceSession[]> {
    const data = await this.authorized("GET", "/v1/auth/sessions");
    const raw = Array.isArray(data.sessions) ? data.sessions : [];
    return raw.flatMap((item) => {
      if (item === null || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      const id = text(row.id);
      if (id.length === 0) return [];
      return [
        {
          id,
          deviceName: text(row.deviceName),
          createdAt: text(row.createdAt),
          lastUsedAt: typeof row.lastUsedAt === "string" ? row.lastUsedAt : null,
          expiresAt: text(row.expiresAt),
          revokedAt: typeof row.revokedAt === "string" ? row.revokedAt : null,
          current: row.current === true,
        },
      ];
    });
  }

  async revokeSession(sessionId: string): Promise<boolean> {
    const data = await this.authorized(
      "DELETE",
      `/v1/auth/sessions/${encodeURIComponent(sessionId)}`,
    );
    return data.revoked === true;
  }

  async listApiKeys(): Promise<ApiKeyRecord[]> {
    const data = await this.authorized("GET", "/v1/auth/keys");
    const raw = Array.isArray(data.keys) ? data.keys : [];
    return raw.flatMap((item) => {
      if (item === null || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      const id = text(row.id);
      if (id.length === 0) return [];
      return [
        {
          id,
          label: text(row.label),
          createdAt: text(row.createdAt),
          lastUsedAt: typeof row.lastUsedAt === "string" ? row.lastUsedAt : null,
          revokedAt: typeof row.revokedAt === "string" ? row.revokedAt : null,
        },
      ];
    });
  }

  /** Create an API key. The raw key is returned once and never stored here. */
  async createApiKey(
    input: { label?: string } = {},
  ): Promise<{ key: string; record: ApiKeyRecord }> {
    const data = await this.authorized("POST", "/v1/auth/keys", {
      label: input.label ?? "",
    });
    const raw = data.apiKey;
    const key = text(data.key);
    if (key.length === 0 || raw === null || typeof raw !== "object") {
      throw new AccountError(
        "bad_response",
        "The cloud API sent an unexpected API key answer.",
        502,
      );
    }
    const row = raw as Record<string, unknown>;
    return {
      key,
      record: {
        id: text(row.id),
        label: text(row.label),
        createdAt: text(row.createdAt),
        lastUsedAt: null,
        revokedAt: null,
      },
    };
  }

  async revokeApiKey(keyId: string): Promise<boolean> {
    const data = await this.authorized("DELETE", `/v1/auth/keys/${encodeURIComponent(keyId)}`);
    return data.revoked === true;
  }

  /** Ask the gateway to email a verification link. Works without a session. */
  async requestEmailVerification(email: string): Promise<void> {
    const result = await this.request("POST", "/v1/auth/verify/request", { body: { email } });
    if (result.status < 200 || result.status >= 300) throw errorFrom(result);
  }

  /** Ask the gateway to email a password reset link. Works without a session. */
  async requestPasswordReset(email: string): Promise<void> {
    const result = await this.request("POST", "/v1/auth/password/forgot", { body: { email } });
    if (result.status < 200 || result.status >= 300) throw errorFrom(result);
  }

  private async refresh(): Promise<boolean> {
    if (this.refreshing) return this.refreshing;
    const current = this.tokens;
    if (!current) return false;
    this.refreshing = (async () => {
      const result = await this.request("POST", "/v1/auth/refresh", {
        body: { refreshToken: current.refreshToken },
      });
      if (result.status !== 200) {
        this.tokens = null;
        return false;
      }
      const user = parseUser(result.data.user) ?? current.user;
      this.tokens = {
        accessToken: text(result.data.accessToken),
        refreshToken: text(result.data.refreshToken),
        accessExpiresAt: text(result.data.accessExpiresAt),
        refreshExpiresAt: text(result.data.refreshExpiresAt),
        user,
        sessionId: current.sessionId,
      };
      return true;
    })();
    try {
      return await this.refreshing;
    } catch {
      return false;
    } finally {
      this.refreshing = null;
    }
  }

  private async authorized(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const token = await this.ensureAccessToken();
    if (!token)
      throw new AccountError("unauthorized", "Sign in to your Kia.AI account first.", 401);
    let result = await this.request(method, path, {
      token,
      ...(body !== undefined ? { body } : {}),
    });
    if (result.status === 401) {
      // One retry after a token refresh (the session may have rotated elsewhere).
      const again = await this.refresh();
      if (again && this.tokens) {
        result = await this.request(method, path, {
          token: this.tokens.accessToken,
          ...(body !== undefined ? { body } : {}),
        });
      }
    }
    if (result.status < 200 || result.status >= 300) throw errorFrom(result);
    return result.data;
  }

  private async request(
    method: string,
    path: string,
    options: { token?: string; body?: unknown } = {},
  ): Promise<ApiResult> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
    } catch {
      throw new AccountError(
        "unreachable",
        "Could not reach the Kia.AI cloud API. Check the connection and the API URL.",
        0,
      );
    }
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = await response.json();
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // The status code still tells the caller what happened.
    }
    return { status: response.status, data };
  }
}

/**
 * `ModelProvider` for the desktop server. It sends requests to the cloud
 * gateway with the static API key when one is set, or with the signed-in
 * account access token otherwise.
 */
export class CloudSessionProvider implements ModelProvider, EmbeddingProvider {
  readonly id = "cloud";
  readonly baseUrl: string;
  private readonly session: CloudSession;
  private readonly staticKey: string | undefined;

  constructor(session: CloudSession, staticKey?: string) {
    this.session = session;
    this.baseUrl = session.baseUrl;
    this.staticKey = staticKey?.trim() || undefined;
  }

  async chat(request: ChatRequest): Promise<Result<ChatMessage, ProviderError>> {
    return (await this.delegate()).chat(request);
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const delegate = await this.delegate();
    yield* delegate.stream(request);
  }

  async listModels(signal?: AbortSignal): Promise<Result<ModelInfo[], ProviderError>> {
    return (await this.delegate()).listModels(signal);
  }

  async health(signal?: AbortSignal): Promise<Result<ProviderHealth, ProviderError>> {
    return (await this.delegate()).health(signal);
  }

  estimateTokens(messages: ChatMessage[]): number {
    return estimateTokens(messages);
  }

  async embed(request: EmbedRequest): Promise<Result<number[][], ProviderError>> {
    return (await this.delegate()).embed(request);
  }

  private async delegate(): Promise<CloudProvider> {
    const token = this.staticKey ?? (await this.session.ensureAccessToken());
    return new CloudProvider({
      baseUrl: this.baseUrl,
      ...(token ? { apiKey: token } : {}),
      fetch: this.session.fetchImpl,
    });
  }
}
