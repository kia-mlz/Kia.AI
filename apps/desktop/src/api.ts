export interface StatusResponse {
  api: boolean;
  workspace: string;
  home: string;
  database: { path: string; schemaVersion: number };
  backend?: string;
  model: string;
  mode: PermissionMode;
  modelServer: { ok: boolean; url: string; version?: string; error?: string };
}

export type PermissionMode = "suggest" | "ask" | "auto-edit" | "full-auto";

export const PERMISSION_MODES: readonly PermissionMode[] = [
  "suggest",
  "ask",
  "auto-edit",
  "full-auto",
];

export const MODE_LABELS: Record<PermissionMode, string> = {
  suggest: "پیشنهاد",
  ask: "پرسش",
  "auto-edit": "ویرایش خودکار",
  "full-auto": "خودکار کامل",
};

export interface ModelOption {
  id: string;
  contextWindow: number | null;
  supportsTools: boolean;
  supportsVision: boolean;
}

export interface SessionSummary {
  id: string;
  title: string;
  model: string;
  updatedAt: string;
}

export interface ToolActivity {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: string;
  output: string;
}

export interface StoredMessage {
  id: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  toolCallId?: string;
  createdAt: string;
}

export interface ChatResponse {
  ok: boolean;
  text: string;
  sessionId: string;
  error?: string;
  tools?: ToolActivity[];
}

export type KnowledgeSourceKind = "project" | "github" | "web" | "note";

export interface LearnSource {
  id: string;
  kind: KnowledgeSourceKind;
  target: string;
  title: string;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  chunks: number;
}

export interface LearnRun {
  at: string;
  sources: number;
  synced: number;
  failed: number;
  added: number;
  removed: number;
  embedded: number;
  errors: string[];
}

export interface LearnState {
  sources: LearnSource[];
  settings: { auto: boolean; intervalMinutes: number; embeddingModel: string };
  embeddingReady: boolean;
  syncing: boolean;
  lastRun: LearnRun | null;
  error: string | null;
}

export interface EngineCatalogModel {
  id: string;
  parameterSize: string;
  quantization: string;
  contextWindow: number;
  supportsTools: boolean;
  supportsEmbedding: boolean;
  sizeBytes: number;
  installed: boolean;
  installedBytes: number | null;
}

export interface EngineJob {
  active: boolean;
  kind: "install" | "pull" | "remove" | null;
  target: string | null;
  status: string;
  completedBytes: number;
  totalBytes: number;
  error?: string;
  done: boolean;
  ok?: boolean;
}

export interface EngineState {
  runtime: { installed: boolean; version: string | null; binaryPath: string };
  modelsDir: string;
  catalog: EngineCatalogModel[];
  job: EngineJob;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

export function getStatus(): Promise<StatusResponse> {
  return request<StatusResponse>("/api/status");
}

export function getModels(): Promise<{ ok: boolean; models: ModelOption[]; error?: string }> {
  return request("/api/models");
}

export function getSessions(): Promise<{ sessions: SessionSummary[] }> {
  return request("/api/sessions");
}

export function getMessages(id: string): Promise<{ messages: StoredMessage[] }> {
  return request(`/api/sessions/${encodeURIComponent(id)}/messages`);
}

export function saveSettings(input: { model?: string; mode?: PermissionMode }): Promise<{
  model: string;
  mode: PermissionMode;
}> {
  return request("/api/settings", { method: "POST", body: JSON.stringify(input) });
}

export function sendChat(input: {
  text: string;
  sessionId?: string;
  model?: string;
  mode?: PermissionMode;
}): Promise<ChatResponse> {
  return request("/api/chat", { method: "POST", body: JSON.stringify(input) });
}

export function getLearn(): Promise<LearnState> {
  return request<LearnState>("/api/learn");
}

export function addLearnSource(input: {
  kind: KnowledgeSourceKind;
  target: string;
}): Promise<{ ok: boolean; duplicate: boolean; source: LearnSource }> {
  return request("/api/learn/sources", { method: "POST", body: JSON.stringify(input) });
}

export function removeLearnSource(id: string): Promise<{ ok: boolean }> {
  return request("/api/learn/remove", { method: "POST", body: JSON.stringify({ id }) });
}

export function syncLearn(
  id?: string,
): Promise<{ ok: boolean; started: boolean; syncing: boolean }> {
  return request("/api/learn/sync", {
    method: "POST",
    body: JSON.stringify(id ? { id } : {}),
  });
}

export function saveLearnSettings(input: {
  enabled: boolean;
  intervalMinutes: number;
}): Promise<{ ok: boolean } & LearnState> {
  return request("/api/learn/auto", { method: "POST", body: JSON.stringify(input) });
}

export function getEngine(): Promise<EngineState> {
  return request<EngineState>("/api/engine");
}

export function installEngineRuntime(): Promise<{ ok: boolean; started: boolean } & EngineState> {
  return request("/api/engine/install", { method: "POST" });
}

export function pullEngineModel(
  model: string,
): Promise<{ ok: boolean; started: boolean } & EngineState> {
  return request("/api/engine/pull", { method: "POST", body: JSON.stringify({ model }) });
}

export function removeEngineModel(
  model: string,
): Promise<{ ok: boolean; started: boolean } & EngineState> {
  return request("/api/engine/remove", { method: "POST", body: JSON.stringify({ model }) });
}

export interface AccountUser {
  id: string;
  email: string;
  tenantId: string;
  emailVerified: boolean;
}

export interface AccountState {
  cloud: { configured: boolean; url: string | null };
  signedIn: boolean;
  user: AccountUser | null;
  sessionId: string | null;
  via: "session" | "api-key" | "none";
  staticKey: boolean;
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

export function getAccount(): Promise<AccountState> {
  return request<AccountState>("/api/account");
}

export function loginAccount(input: {
  email: string;
  password: string;
  deviceName?: string;
}): Promise<
  { ok: boolean } & { signedIn: boolean; user: AccountUser | null; sessionId: string | null }
> {
  return request("/api/account/login", { method: "POST", body: JSON.stringify(input) });
}

export function logoutAccount(): Promise<{ ok: boolean }> {
  return request("/api/account/logout", { method: "POST", body: JSON.stringify({}) });
}

export function getAccountSessions(): Promise<{ sessions: DeviceSession[] }> {
  return request("/api/account/sessions");
}

export function revokeAccountSession(id: string): Promise<{ ok: boolean; revoked: boolean }> {
  return request(`/api/account/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface ApiKeyRecord {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export function getApiKeys(): Promise<{ keys: ApiKeyRecord[] }> {
  return request<{ keys: ApiKeyRecord[] }>("/api/account/keys");
}

export function createApiKey(label: string): Promise<{
  ok: boolean;
  key: string;
  apiKey: ApiKeyRecord;
}> {
  return request("/api/account/keys", { method: "POST", body: JSON.stringify({ label }) });
}

export function revokeApiKey(id: string): Promise<{ ok: boolean; revoked: boolean }> {
  return request(`/api/account/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function requestVerifyEmail(email: string): Promise<{ ok: boolean }> {
  return request("/api/account/verify/request", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function requestPasswordReset(email: string): Promise<{ ok: boolean }> {
  return request("/api/account/password/forgot", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}
