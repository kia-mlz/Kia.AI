import type {
  ChatMessage,
  ChatRequest,
  EmbeddingProvider,
  ModelInfo,
  ModelProvider,
  ToolSpec,
} from "@kia/providers";
import type { AuthStore, AuthUser, IssuedSession, UsageStore } from "@kia/storage";
import type { Mailer } from "./mail.ts";
import { isPlausibleToken, messagePage, resetPasswordPage, verifyEmailPage } from "./pages.ts";

/**
 * Kia.AI cloud API gateway, contract `v1`.
 *
 * It handles authentication, tenant scope, rate limits, monthly token quota,
 * request validation, the SSE chat stream, embeddings, and usage events. The
 * model itself runs behind a `ModelProvider` (a dev backend today, a GPU
 * inference service in production).
 *
 * This module is transport-free: `fetch(request)` is a standard handler, so
 * tests and the Bun server use the same code.
 */

export const GATEWAY_VERSION = "0.1.0";

export interface GatewayLimits {
  /** Requests per tenant per 60 seconds. Defaults to 60. */
  requestsPerMinute?: number;
  /** Monthly token quota per tenant. No quota when omitted. */
  monthlyTokenQuota?: number;
  /** Largest accepted request body in bytes. Defaults to 512 KiB. */
  maxBodyBytes?: number;
  /** Largest number of texts in one embedding request. Defaults to 64. */
  maxEmbeddingBatch?: number;
}

export interface GatewayOptions {
  /** Map of API key -> tenant ID. Keys are compared as opaque strings. */
  keys: ReadonlyMap<string, string>;
  /** Inference backend. `embed()` is required for `/v1/embeddings`. */
  provider: ModelProvider & Partial<EmbeddingProvider>;
  /** Usage event store. Omit in throwaway tests only. */
  usage?: UsageStore;
  /** Account store for `/v1/auth/*` and for account API keys. Optional in dev. */
  auth?: AuthStore;
  /** Mail transport for verification and password reset links. */
  mailer?: Mailer;
  /** Public base URL used in email links. Defaults to `http://127.0.0.1:8790`. */
  publicUrl?: string;
  limits?: GatewayLimits;
  /** Override the clock. Tests use this. */
  now?: () => number;
  /** Service version reported by `/v1/health`. */
  version?: string;
}

export interface Gateway {
  fetch(request: Request): Promise<Response>;
  readonly version: string;
}

const DEFAULT_RPM = 60;
const DEFAULT_MAX_BODY_BYTES = 512 * 1024;
const DEFAULT_EMBED_BATCH = 64;
const RATE_WINDOW_MS = 60_000;
const ROLES = new Set(["system", "user", "assistant", "tool"]);

interface ErrorBody {
  error: { code: string; message: string };
}

/** Who is calling: a verified tenant, plus user/session/key when known. */
interface Caller {
  tenantId: string;
  userId?: string;
  sessionId?: string;
  keyId?: string;
}

const LOGIN_FAILURE_LIMIT = 10;
const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;
const MAIL_REQUEST_LIMIT = 3;
const MAIL_REQUEST_WINDOW_MS = 15 * 60_000;
const DEFAULT_PUBLIC_URL = "http://127.0.0.1:8790";

function errorResponse(status: number, code: string, message: string): Response {
  const body: ErrorBody = { error: { code, message } };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function bearerToken(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || undefined;
}

function monthStartIso(nowMs: number): string {
  const date = new Date(nowMs);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString();
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseMessages(raw: unknown): ChatMessage[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const messages: ChatMessage[] = [];
  for (const item of raw as Array<Record<string, unknown>>) {
    if (item === null || typeof item !== "object") return undefined;
    const role = item.role;
    const content = item.content;
    if (typeof role !== "string" || !ROLES.has(role)) return undefined;
    if (typeof content !== "string") return undefined;
    const message: ChatMessage = { role: role as ChatMessage["role"], content };
    if (Array.isArray(item.toolCalls)) {
      message.toolCalls = item.toolCalls as ChatMessage["toolCalls"];
    }
    if (typeof item.toolCallId === "string") message.toolCallId = item.toolCallId;
    if (typeof item.name === "string") message.name = item.name;
    messages.push(message);
  }
  return messages;
}

function parseTools(raw: unknown): ToolSpec[] | undefined | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return null;
  const tools: ToolSpec[] = [];
  for (const item of raw as Array<Record<string, unknown>>) {
    if (item === null || typeof item !== "object") return null;
    if (typeof item.name !== "string" || typeof item.description !== "string") return null;
    if (item.parameters === null || typeof item.parameters !== "object") return null;
    tools.push({
      name: item.name,
      description: item.description,
      parameters: item.parameters as ToolSpec["parameters"],
    });
  }
  return tools;
}

function findModel(models: ModelInfo[], id: string): ModelInfo | undefined {
  return models.find((model) => model.id === id);
}

export function createGateway(options: GatewayOptions): Gateway {
  const limits = options.limits ?? {};
  const rpm = limits.requestsPerMinute ?? DEFAULT_RPM;
  const monthlyTokenQuota = limits.monthlyTokenQuota;
  const maxBodyBytes = limits.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxEmbeddingBatch = limits.maxEmbeddingBatch ?? DEFAULT_EMBED_BATCH;
  const now = options.now ?? (() => Date.now());
  const version = options.version ?? GATEWAY_VERSION;
  const publicUrl = (options.publicUrl ?? DEFAULT_PUBLIC_URL).replace(/\/+$/, "");
  const windowStart = new Map<string, { start: number; count: number }>();

  function checkRate(tenantId: string): boolean {
    const time = now();
    const entry = windowStart.get(tenantId);
    if (!entry || time - entry.start >= RATE_WINDOW_MS) {
      windowStart.set(tenantId, { start: time, count: 1 });
      return true;
    }
    if (entry.count >= rpm) return false;
    entry.count += 1;
    return true;
  }

  function quotaExceeded(tenantId: string): boolean {
    if (monthlyTokenQuota === undefined || !options.usage) return false;
    const used = options.usage.tokensSince(tenantId, monthStartIso(now()));
    return used >= monthlyTokenQuota;
  }

  async function readJsonBody(
    request: Request,
  ): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; response: Response }> {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > maxBodyBytes) {
      return {
        ok: false,
        response: errorResponse(413, "invalid_request", "The request body is too large."),
      };
    }
    let text: string;
    try {
      text = await request.text();
    } catch {
      return {
        ok: false,
        response: errorResponse(400, "invalid_request", "The request body could not be read."),
      };
    }
    if (text.length > maxBodyBytes) {
      return {
        ok: false,
        response: errorResponse(413, "invalid_request", "The request body is too large."),
      };
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("not an object");
      }
      return { ok: true, value: parsed as Record<string, unknown> };
    } catch {
      return {
        ok: false,
        response: errorResponse(400, "invalid_request", "The request body is not valid JSON."),
      };
    }
  }

  async function handleModels(requestId: string): Promise<Response> {
    const listed = await options.provider.listModels();
    if (!listed.ok) {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "The model service is not ready."),
        requestId,
      );
    }
    return withRequestId(
      new Response(JSON.stringify({ models: listed.value }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      }),
      requestId,
    );
  }

  async function handleChat(
    request: Request,
    tenantId: string,
    requestId: string,
  ): Promise<Response> {
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const input = body.value;
    const model = typeof input.model === "string" ? input.model.trim() : "";
    if (model.length === 0) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`model` is required."),
        requestId,
      );
    }
    const messages = parseMessages(input.messages);
    if (!messages) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`messages` must be a non-empty list of messages."),
        requestId,
      );
    }
    const tools = parseTools(input.tools);
    if (tools === null) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`tools` has an invalid shape."),
        requestId,
      );
    }
    const listed = await options.provider.listModels(request.signal);
    if (!listed.ok) {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "The model service is not ready."),
        requestId,
      );
    }
    const info = findModel(listed.value, model);
    if (!info) {
      return withRequestId(
        errorResponse(404, "model_not_found", `The model "${model}" is not offered.`),
        requestId,
      );
    }
    if (info.supportsEmbedding && !info.supportsTools && !info.supportsStreaming) {
      return withRequestId(
        errorResponse(400, "invalid_request", `The model "${model}" does not support chat.`),
        requestId,
      );
    }

    const chatRequest: ChatRequest = {
      model,
      messages,
      ...(tools && tools.length > 0 ? { tools } : {}),
      ...(typeof input.temperature === "number" ? { temperature: input.temperature } : {}),
      ...(typeof input.maxTokens === "number" ? { maxTokens: input.maxTokens } : {}),
      signal: request.signal,
    };
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: unknown): void => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        };
        let promptTokens = options.provider.estimateTokens(messages);
        let completionTokens = 0;
        const record = (): void => {
          options.usage?.record({
            tenantId,
            requestId,
            endpoint: "chat.stream",
            model,
            promptTokens,
            completionTokens,
          });
        };
        try {
          for await (const event of options.provider.stream(chatRequest)) {
            if (event.type === "error") {
              send({ type: "error", code: event.error.code, message: event.error.message });
              record();
              controller.close();
              return;
            }
            if (event.type === "text") send({ type: "text", delta: event.delta });
            if (event.type === "tool_call") send({ type: "tool_call", call: event.call });
            if (event.type === "done") {
              if (typeof event.usage?.promptTokens === "number") {
                promptTokens = event.usage.promptTokens;
              }
              if (typeof event.usage?.completionTokens === "number") {
                completionTokens = event.usage.completionTokens;
              }
              send({
                type: "done",
                finishReason: event.finishReason,
                ...(event.usage ? { usage: event.usage } : {}),
              });
            }
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
          record();
        } catch (cause) {
          send({
            type: "error",
            code: "provider_unavailable",
            message: cause instanceof Error ? cause.message : "The model service failed.",
          });
          record();
          controller.close();
        }
      },
    });
    return withRequestId(
      new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        },
      }),
      requestId,
    );
  }

  async function handleEmbeddings(
    request: Request,
    tenantId: string,
    requestId: string,
  ): Promise<Response> {
    if (typeof options.provider.embed !== "function") {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "This gateway has no embedding backend."),
        requestId,
      );
    }
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const input = body.value;
    const model = typeof input.model === "string" ? input.model.trim() : "";
    if (model.length === 0) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`model` is required."),
        requestId,
      );
    }
    if (!isStringArray(input.input) || input.input.length === 0) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`input` must be a non-empty list of texts."),
        requestId,
      );
    }
    if (input.input.length > maxEmbeddingBatch) {
      return withRequestId(
        errorResponse(
          400,
          "invalid_request",
          `A request can embed at most ${maxEmbeddingBatch} texts.`,
        ),
        requestId,
      );
    }
    const listed = await options.provider.listModels(request.signal);
    if (!listed.ok) {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "The model service is not ready."),
        requestId,
      );
    }
    const info = findModel(listed.value, model);
    if (!info) {
      return withRequestId(
        errorResponse(404, "model_not_found", `The model "${model}" is not offered.`),
        requestId,
      );
    }
    if (!info.supportsEmbedding) {
      return withRequestId(
        errorResponse(400, "invalid_request", `The model "${model}" does not support embeddings.`),
        requestId,
      );
    }
    const result = await options.provider.embed({
      model,
      input: input.input,
      signal: request.signal,
    });
    if (!result.ok) {
      const status = statusForProviderError(result.error.code);
      return withRequestId(
        errorResponse(status, result.error.code, result.error.message),
        requestId,
      );
    }
    const promptTokens = input.input.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0);
    options.usage?.record({
      tenantId,
      requestId,
      endpoint: "embeddings",
      model,
      promptTokens,
      completionTokens: 0,
    });
    return withRequestId(
      new Response(
        JSON.stringify({
          embeddings: result.value,
          model,
          dimensions: result.value[0]?.length ?? 0,
        }),
        { status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
      ),
      requestId,
    );
  }

  const loginFailures = new Map<string, { start: number; count: number }>();
  const mailRequests = new Map<string, { start: number; count: number }>();

  function tooManyMailRequests(email: string): boolean {
    const entry = mailRequests.get(email);
    if (!entry || now() - entry.start >= MAIL_REQUEST_WINDOW_MS) return false;
    return entry.count >= MAIL_REQUEST_LIMIT;
  }

  function noteMailRequest(email: string): void {
    const entry = mailRequests.get(email);
    if (!entry || now() - entry.start >= MAIL_REQUEST_WINDOW_MS) {
      mailRequests.set(email, { start: now(), count: 1 });
      return;
    }
    entry.count += 1;
  }

  function tooManyFailures(email: string): boolean {
    const entry = loginFailures.get(email);
    if (!entry || now() - entry.start >= LOGIN_FAILURE_WINDOW_MS) return false;
    return entry.count >= LOGIN_FAILURE_LIMIT;
  }

  function noteFailure(email: string): void {
    const entry = loginFailures.get(email);
    if (!entry || now() - entry.start >= LOGIN_FAILURE_WINDOW_MS) {
      loginFailures.set(email, { start: now(), count: 1 });
      return;
    }
    entry.count += 1;
  }

  async function handleVerifyRequest(request: Request, requestId: string): Promise<Response> {
    if (!options.auth) {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "This gateway has no account store."),
        requestId,
      );
    }
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const email = typeof body.value.email === "string" ? body.value.email.trim().toLowerCase() : "";
    if (email.length === 0) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`email` is required."),
        requestId,
      );
    }
    if (tooManyMailRequests(email)) {
      return withRequestId(
        errorResponse(429, "rate_limited", "Too many email requests. Wait and try again."),
        requestId,
      );
    }
    noteMailRequest(email);
    // The response is the same for known and unknown emails (no enumeration).
    const user = options.auth.findUserByEmail(email);
    if (user && !user.emailVerifiedAt) {
      const issued = options.auth.createEmailVerification(user.id);
      if (issued.ok && options.mailer) {
        const link = `${publicUrl}/verify-email?token=${encodeURIComponent(issued.token)}`;
        await options.mailer.send({
          to: user.email,
          subject: "Verify your Kia.AI email address",
          text: `Open this link to verify your email address:\n${link}\n\nThe link expires in 24 hours. If you did not create a Kia.AI account, ignore this email.`,
        });
      }
    }
    return withRequestId(jsonResponse(200, { ok: true }), requestId);
  }

  async function handleVerifyConfirm(request: Request, requestId: string): Promise<Response> {
    if (!options.auth) {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "This gateway has no account store."),
        requestId,
      );
    }
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const token = typeof body.value.token === "string" ? body.value.token : "";
    if (token.length === 0) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`token` is required."),
        requestId,
      );
    }
    const result = options.auth.verifyEmail(token);
    if (!result.ok) {
      return withRequestId(
        errorResponse(
          400,
          result.error === "expired" ? "expired_token" : "invalid_token",
          result.message,
        ),
        requestId,
      );
    }
    return withRequestId(
      jsonResponse(200, {
        ok: true,
        user: {
          id: result.user.id,
          email: result.user.email,
          tenantId: result.user.tenantId,
          emailVerified: true,
        },
      }),
      requestId,
    );
  }

  async function handlePasswordForgot(request: Request, requestId: string): Promise<Response> {
    if (!options.auth) {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "This gateway has no account store."),
        requestId,
      );
    }
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const email = typeof body.value.email === "string" ? body.value.email.trim().toLowerCase() : "";
    if (email.length === 0) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`email` is required."),
        requestId,
      );
    }
    if (tooManyMailRequests(email)) {
      return withRequestId(
        errorResponse(429, "rate_limited", "Too many email requests. Wait and try again."),
        requestId,
      );
    }
    noteMailRequest(email);
    // The response is the same for known and unknown emails (no enumeration).
    const user = options.auth.findUserByEmail(email);
    if (user) {
      const issued = options.auth.createPasswordReset(user.email);
      if (issued.ok && options.mailer) {
        const link = `${publicUrl}/reset-password?token=${encodeURIComponent(issued.token)}`;
        await options.mailer.send({
          to: user.email,
          subject: "Reset your Kia.AI password",
          text: `Open this link to set a new password:\n${link}\n\nThe link expires in 30 minutes. All signed-in devices are signed out after the change. If you did not ask for a reset, ignore this email.`,
        });
      }
    }
    return withRequestId(jsonResponse(200, { ok: true }), requestId);
  }

  async function handlePasswordReset(request: Request, requestId: string): Promise<Response> {
    if (!options.auth) {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "This gateway has no account store."),
        requestId,
      );
    }
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const token = typeof body.value.token === "string" ? body.value.token : "";
    const password = typeof body.value.password === "string" ? body.value.password : "";
    if (token.length === 0 || password.length === 0) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`token` and `password` are required."),
        requestId,
      );
    }
    const result = await options.auth.resetPassword(token, password);
    if (!result.ok) {
      const code =
        result.error === "weak_password"
          ? "weak_password"
          : result.error === "expired"
            ? "expired_token"
            : "invalid_token";
      return withRequestId(errorResponse(400, code, result.message), requestId);
    }
    return withRequestId(jsonResponse(200, { ok: true }), requestId);
  }

  function callerOf(request: Request): Caller | undefined {
    const token = bearerToken(request);
    if (!token) return undefined;
    const staticTenant = options.keys.get(token);
    if (staticTenant) return { tenantId: staticTenant };
    if (!options.auth) return undefined;
    return options.auth.authenticateAccessToken(token) ?? options.auth.authenticateApiKey(token);
  }

  async function readForm(
    request: Request,
  ): Promise<{ ok: true; form: URLSearchParams } | { ok: false }> {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > maxBodyBytes) return { ok: false };
    let body: string;
    try {
      body = await request.text();
    } catch {
      return { ok: false };
    }
    if (body.length > maxBodyBytes) return { ok: false };
    return { ok: true, form: new URLSearchParams(body) };
  }

  async function handleEmailPage(
    path: "/verify-email" | "/reset-password",
    request: Request,
    url: URL,
    requestId: string,
  ): Promise<Response> {
    if (!options.auth) {
      return withRequestId(
        htmlResponse(503, messagePage("حساب‌ها فعال نیستند", "این درگاه هنوز حساب کاربری ندارد.")),
        requestId,
      );
    }
    const verify = path === "/verify-email";
    if (request.method === "GET") {
      const token = url.searchParams.get("token") ?? "";
      if (!isPlausibleToken(token)) {
        return withRequestId(
          htmlResponse(
            400,
            messagePage(
              "لینک نامعتبر",
              verify ? "این لینک تأیید معتبر نیست." : "این لینک بازیابی رمز معتبر نیست.",
            ),
          ),
          requestId,
        );
      }
      return withRequestId(
        htmlResponse(200, verify ? verifyEmailPage(token) : resetPasswordPage(token)),
        requestId,
      );
    }
    if (request.method !== "POST") {
      return withRequestId(
        htmlResponse(405, messagePage("روش نادرست", "این نشانی فقط GET و POST را می‌پذیرد.")),
        requestId,
      );
    }
    const parsed = await readForm(request);
    if (!parsed.ok) {
      return withRequestId(
        htmlResponse(413, messagePage("درخواست بزرگ", "حجم درخواست زیاد است.")),
        requestId,
      );
    }
    const token = parsed.form.get("token") ?? "";
    if (!isPlausibleToken(token)) {
      return withRequestId(
        htmlResponse(400, messagePage("لینک نامعتبر", "این لینک معتبر نیست.")),
        requestId,
      );
    }
    if (verify) {
      const result = options.auth.verifyEmail(token);
      if (!result.ok) {
        return withRequestId(
          htmlResponse(
            400,
            messagePage(
              "تأیید نشد",
              result.error === "expired"
                ? "این لینک منقضی شده است. لینک تازه بگیر."
                : "این لینک معتبر نیست یا قبلاً استفاده شده است.",
            ),
          ),
          requestId,
        );
      }
      return withRequestId(
        htmlResponse(
          200,
          messagePage(
            "ایمیل تأیید شد",
            "نشانی ایمیل حساب Kia.AI تأیید شد. می‌توانی به برنامه برگردی.",
          ),
        ),
        requestId,
      );
    }
    const password = parsed.form.get("password") ?? "";
    const confirm = parsed.form.get("confirm") ?? "";
    if (password !== confirm) {
      return withRequestId(
        htmlResponse(400, messagePage("رمز عوض نشد", "دو رمز با هم یکسان نیستند.")),
        requestId,
      );
    }
    const result = await options.auth.resetPassword(token, password);
    if (!result.ok) {
      const message =
        result.error === "weak_password"
          ? "رمز باید دست‌کم ۸ نویسه باشد."
          : result.error === "expired"
            ? "این لینک منقضی شده است. لینک تازه بگیر."
            : "این لینک معتبر نیست یا قبلاً استفاده شده است.";
      return withRequestId(htmlResponse(400, messagePage("رمز عوض نشد", message)), requestId);
    }
    return withRequestId(
      htmlResponse(
        200,
        messagePage(
          "رمز عوض شد",
          "رمز عبور تازه ذخیره شد. همهٔ دستگاه‌ها از حساب خارج شدند. حالا با رمز تازه وارد شو.",
        ),
      ),
      requestId,
    );
  }

  async function handleLogin(request: Request, requestId: string): Promise<Response> {
    if (!options.auth) {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "This gateway has no account store."),
        requestId,
      );
    }
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const email = typeof body.value.email === "string" ? body.value.email.trim().toLowerCase() : "";
    const password = typeof body.value.password === "string" ? body.value.password : "";
    const deviceName = typeof body.value.deviceName === "string" ? body.value.deviceName : "";
    if (email.length === 0 || password.length === 0) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`email` and `password` are required."),
        requestId,
      );
    }
    if (tooManyFailures(email)) {
      return withRequestId(
        errorResponse(429, "rate_limited", "Too many sign-in attempts. Wait and try again."),
        requestId,
      );
    }
    const user = options.auth.findUserByEmail(email);
    const valid = user ? await options.auth.verifyPassword(user.id, password) : false;
    if (!user || !valid) {
      noteFailure(email);
      return withRequestId(
        errorResponse(401, "unauthorized", "Email or password is not correct."),
        requestId,
      );
    }
    loginFailures.delete(email);
    const issued = options.auth.createSession(user.id, deviceName);
    if (!issued.ok) {
      return withRequestId(errorResponse(401, "unauthorized", issued.message), requestId);
    }
    return withRequestId(jsonResponse(200, sessionBody(user, issued)), requestId);
  }

  async function handleRefresh(request: Request, requestId: string): Promise<Response> {
    if (!options.auth) {
      return withRequestId(
        errorResponse(503, "provider_unavailable", "This gateway has no account store."),
        requestId,
      );
    }
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const token = typeof body.value.refreshToken === "string" ? body.value.refreshToken : "";
    if (token.length === 0) {
      return withRequestId(
        errorResponse(400, "invalid_request", "`refreshToken` is required."),
        requestId,
      );
    }
    const issued = options.auth.refreshSession(token);
    if (!issued.ok) {
      return withRequestId(errorResponse(401, "unauthorized", issued.message), requestId);
    }
    const user = options.auth.getUser(issued.session.userId);
    if (!user) {
      return withRequestId(
        errorResponse(401, "unauthorized", "The account no longer exists."),
        requestId,
      );
    }
    return withRequestId(jsonResponse(200, sessionBody(user, issued)), requestId);
  }

  async function handleLogout(request: Request, requestId: string): Promise<Response> {
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const token = typeof body.value.refreshToken === "string" ? body.value.refreshToken : "";
    if (options.auth && token.length > 0) options.auth.revokeSessionByRefresh(token);
    return withRequestId(jsonResponse(200, { ok: true }), requestId);
  }

  function handleMe(caller: Caller, requestId: string): Response {
    if (!caller.userId || !options.auth) {
      return withRequestId(
        jsonResponse(200, { tenantId: caller.tenantId, user: null, via: "platform-key" }),
        requestId,
      );
    }
    const user = options.auth.getUser(caller.userId);
    return withRequestId(
      jsonResponse(200, {
        tenantId: caller.tenantId,
        user: user
          ? {
              id: user.id,
              email: user.email,
              tenantId: user.tenantId,
              emailVerified: user.emailVerifiedAt !== null,
            }
          : null,
        sessionId: caller.sessionId ?? null,
        keyId: caller.keyId ?? null,
      }),
      requestId,
    );
  }

  function handleSessions(caller: Caller, requestId: string): Response {
    if (!caller.userId || !options.auth) {
      return withRequestId(
        errorResponse(
          400,
          "invalid_request",
          "Sessions belong to user accounts, not platform keys.",
        ),
        requestId,
      );
    }
    return withRequestId(
      jsonResponse(200, {
        sessions: options.auth.listSessions(caller.userId).map((session) => ({
          id: session.id,
          deviceName: session.deviceName,
          createdAt: session.createdAt,
          lastUsedAt: session.lastUsedAt,
          expiresAt: session.expiresAt,
          revokedAt: session.revokedAt,
          current: session.id === caller.sessionId,
        })),
      }),
      requestId,
    );
  }

  function handleRevokeSession(caller: Caller, sessionId: string, requestId: string): Response {
    if (!caller.userId || !options.auth) {
      return withRequestId(
        errorResponse(
          400,
          "invalid_request",
          "Sessions belong to user accounts, not platform keys.",
        ),
        requestId,
      );
    }
    const revoked = options.auth.revokeSessionById(caller.userId, sessionId);
    return withRequestId(jsonResponse(200, { ok: true, revoked }), requestId);
  }

  /** API key management needs a signed-in session, not an API key or platform key. */
  function sessionOnly(caller: Caller, requestId: string): Response | undefined {
    if (!options.auth || !caller.userId || !caller.sessionId) {
      return withRequestId(
        errorResponse(
          403,
          "forbidden",
          "API keys can be managed only with an account sign-in session.",
        ),
        requestId,
      );
    }
    return undefined;
  }

  function handleListKeys(caller: Caller, requestId: string): Response {
    const denied = sessionOnly(caller, requestId);
    if (denied) return denied;
    const keys = (options.auth?.listApiKeys(caller.userId ?? "") ?? []).map((key) => ({
      id: key.id,
      label: key.label,
      createdAt: key.createdAt,
      lastUsedAt: key.lastUsedAt,
      revokedAt: key.revokedAt,
    }));
    return withRequestId(jsonResponse(200, { keys }), requestId);
  }

  async function handleCreateKey(
    request: Request,
    caller: Caller,
    requestId: string,
  ): Promise<Response> {
    const denied = sessionOnly(caller, requestId);
    if (denied) return denied;
    const body = await readJsonBody(request);
    if (!body.ok) return withRequestId(body.response, requestId);
    const rawLabel = body.value.label;
    if (rawLabel !== undefined && typeof rawLabel !== "string") {
      return withRequestId(
        errorResponse(400, "invalid_request", "`label` must be a string."),
        requestId,
      );
    }
    const label = (rawLabel ?? "").trim().slice(0, 60) || "API key";
    const created = options.auth?.createApiKey(caller.userId ?? "", label);
    if (!created?.ok) {
      return withRequestId(
        errorResponse(404, "not_found", created?.message ?? "User not found."),
        requestId,
      );
    }
    return withRequestId(
      jsonResponse(200, {
        key: created.key,
        apiKey: {
          id: created.record.id,
          label: created.record.label,
          createdAt: created.record.createdAt,
          lastUsedAt: created.record.lastUsedAt,
          revokedAt: created.record.revokedAt,
        },
      }),
      requestId,
    );
  }

  function handleRevokeKey(caller: Caller, keyId: string, requestId: string): Response {
    const denied = sessionOnly(caller, requestId);
    if (denied) return denied;
    const revoked = options.auth?.revokeApiKey(caller.userId ?? "", keyId) ?? false;
    return withRequestId(jsonResponse(200, { ok: true, revoked }), requestId);
  }

  return {
    version,
    async fetch(request: Request): Promise<Response> {
      const requestId = request.headers.get("x-kia-request-id")?.trim() || crypto.randomUUID();
      const url = new URL(request.url);
      const path = url.pathname;

      if (request.method === "GET" && path === "/v1/health") {
        return withRequestId(
          new Response(JSON.stringify({ ok: true, version, contract: "v1" }), {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" },
          }),
          requestId,
        );
      }

      if (path === "/verify-email" || path === "/reset-password") {
        return handleEmailPage(path, request, url, requestId);
      }

      if (request.method === "POST" && path === "/v1/auth/login") {
        return handleLogin(request, requestId);
      }
      if (request.method === "POST" && path === "/v1/auth/refresh") {
        return handleRefresh(request, requestId);
      }
      if (request.method === "POST" && path === "/v1/auth/logout") {
        return handleLogout(request, requestId);
      }
      if (request.method === "POST" && path === "/v1/auth/verify/request") {
        return handleVerifyRequest(request, requestId);
      }
      if (request.method === "POST" && path === "/v1/auth/verify/confirm") {
        return handleVerifyConfirm(request, requestId);
      }
      if (request.method === "POST" && path === "/v1/auth/password/forgot") {
        return handlePasswordForgot(request, requestId);
      }
      if (request.method === "POST" && path === "/v1/auth/password/reset") {
        return handlePasswordReset(request, requestId);
      }

      const sessionPath = path.startsWith("/v1/auth/sessions/")
        ? path.slice("/v1/auth/sessions/".length)
        : undefined;
      const apiKeyPath = path.startsWith("/v1/auth/keys/")
        ? path.slice("/v1/auth/keys/".length)
        : undefined;
      const known =
        path === "/v1/models" ||
        path === "/v1/chat/stream" ||
        path === "/v1/embeddings" ||
        path === "/v1/auth/me" ||
        path === "/v1/auth/sessions" ||
        path === "/v1/auth/keys" ||
        (sessionPath !== undefined && sessionPath.length > 0) ||
        (apiKeyPath !== undefined && apiKeyPath.length > 0);
      if (!known) {
        return withRequestId(errorResponse(404, "invalid_request", "Unknown endpoint."), requestId);
      }

      const caller = callerOf(request);
      if (!caller) {
        return withRequestId(
          errorResponse(401, "unauthorized", "A valid Kia.AI API key or access token is required."),
          requestId,
        );
      }
      const tenantId = caller.tenantId;

      if (!checkRate(tenantId)) {
        return withRequestId(
          errorResponse(429, "rate_limited", "Too many requests. Wait a moment and try again."),
          requestId,
        );
      }

      if (path === "/v1/auth/me") {
        if (request.method !== "GET") {
          return withRequestId(
            errorResponse(405, "invalid_request", "Use GET for this endpoint."),
            requestId,
          );
        }
        return handleMe(caller, requestId);
      }
      if (path === "/v1/auth/sessions") {
        if (request.method !== "GET") {
          return withRequestId(
            errorResponse(405, "invalid_request", "Use GET for this endpoint."),
            requestId,
          );
        }
        return handleSessions(caller, requestId);
      }
      if (sessionPath !== undefined) {
        if (request.method !== "DELETE") {
          return withRequestId(
            errorResponse(405, "invalid_request", "Use DELETE for this endpoint."),
            requestId,
          );
        }
        return handleRevokeSession(caller, decodeURIComponent(sessionPath), requestId);
      }
      if (path === "/v1/auth/keys") {
        if (request.method === "GET") return handleListKeys(caller, requestId);
        if (request.method === "POST") return handleCreateKey(request, caller, requestId);
        return withRequestId(
          errorResponse(405, "invalid_request", "Use GET or POST for this endpoint."),
          requestId,
        );
      }
      if (apiKeyPath !== undefined) {
        if (request.method !== "DELETE") {
          return withRequestId(
            errorResponse(405, "invalid_request", "Use DELETE for this endpoint."),
            requestId,
          );
        }
        return handleRevokeKey(caller, decodeURIComponent(apiKeyPath), requestId);
      }

      if (path === "/v1/models") {
        if (request.method !== "GET") {
          return withRequestId(
            errorResponse(405, "invalid_request", "Use GET for this endpoint."),
            requestId,
          );
        }
        return handleModels(requestId);
      }

      if (request.method !== "POST") {
        return withRequestId(
          errorResponse(405, "invalid_request", "Use POST for this endpoint."),
          requestId,
        );
      }
      if (quotaExceeded(tenantId)) {
        return withRequestId(
          errorResponse(
            402,
            "quota_exceeded",
            "The monthly token quota for this account is used up.",
          ),
          requestId,
        );
      }
      if (path === "/v1/chat/stream") return handleChat(request, tenantId, requestId);
      return handleEmbeddings(request, tenantId, requestId);
    },
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** HTML page response for email links. No scripts run on these pages. */
function htmlResponse(status: number, html: string): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    },
  });
}

function sessionBody(user: AuthUser, issued: IssuedSession): Record<string, unknown> {
  return {
    accessToken: issued.accessToken,
    accessExpiresAt: issued.accessExpiresAt,
    refreshToken: issued.refreshToken,
    refreshExpiresAt: issued.refreshExpiresAt,
    session: {
      id: issued.session.id,
      deviceName: issued.session.deviceName,
      createdAt: issued.session.createdAt,
      expiresAt: issued.session.expiresAt,
      lastUsedAt: issued.session.lastUsedAt,
      revokedAt: issued.session.revokedAt,
    },
    user: {
      id: user.id,
      email: user.email,
      tenantId: user.tenantId,
      emailVerified: user.emailVerifiedAt !== null,
    },
  };
}

function statusForProviderError(code: string): number {
  if (code === "unauthorized") return 401;
  if (code === "quota_exceeded") return 402;
  if (code === "model_not_found") return 404;
  if (code === "rate_limited") return 429;
  if (code === "invalid_request") return 400;
  if (code === "timeout") return 504;
  if (code === "cancelled") return 499;
  if (code === "provider_unavailable") return 503;
  return 502;
}

function withRequestId(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  headers.set("x-kia-request-id", requestId);
  return new Response(response.body, { status: response.status, headers });
}
