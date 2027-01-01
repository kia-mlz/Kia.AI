import type { JsonSchema } from "@kia/providers";
import { ok } from "@kia/shared";
import { errorOutcome, type KiaTool, okOutcome, safeChildEnv } from "@kia/tools";
import type { McpServerConfig } from "./plugins.ts";

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export class McpError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "McpError";
    this.code = code;
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface McpMessage {
  id?: unknown;
  result?: unknown;
  error?: { message?: unknown };
}

/**
 * Minimal MCP client over stdio: newline-delimited JSON-RPC. It supports
 * `initialize`, `tools/list`, and `tools/call`. One instance is one server
 * process; `close()` kills it.
 */
export class McpSession {
  private readonly proc: ReturnType<typeof Bun.spawn>;
  private readonly timeoutMs: number;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private buffer = "";
  private closed = false;

  private constructor(config: McpServerConfig, cwd: string, timeoutMs: number) {
    this.timeoutMs = timeoutMs;
    this.proc = Bun.spawn([config.command, ...config.args], {
      cwd,
      env: safeChildEnv(config.env),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    void this.readLoop();
  }

  static start(config: McpServerConfig, options: { cwd: string; timeoutMs?: number }): McpSession {
    return new McpSession(config, options.cwd, options.timeoutMs ?? 15_000);
  }

  async initialize(): Promise<void> {
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "kia-ai", version: "0.1.0" },
    });
    this.notify("notifications/initialized", {});
  }

  async listTools(): Promise<McpToolInfo[]> {
    const result = await this.request("tools/list", {});
    const tools = (result as { tools?: unknown } | null)?.tools;
    if (!Array.isArray(tools)) {
      throw new McpError("bad_response", "The MCP server sent an invalid tool list.");
    }
    const infos: McpToolInfo[] = [];
    for (const item of tools as Array<Record<string, unknown>>) {
      if (item === null || typeof item !== "object") continue;
      const name = typeof item.name === "string" ? item.name : "";
      if (name.length === 0) continue;
      const schema =
        item.inputSchema !== null &&
        typeof item.inputSchema === "object" &&
        !Array.isArray(item.inputSchema)
          ? (item.inputSchema as Record<string, unknown>)
          : { type: "object", properties: {} };
      infos.push({
        name,
        description: typeof item.description === "string" ? item.description : "",
        inputSchema: schema,
      });
    }
    return infos;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    const result = await this.request("tools/call", { name, arguments: args });
    const record =
      result !== null && typeof result === "object"
        ? (result as { content?: unknown; isError?: unknown })
        : {};
    const parts: string[] = [];
    if (Array.isArray(record.content)) {
      for (const item of record.content as Array<Record<string, unknown>>) {
        if (item !== null && typeof item === "object" && typeof item.text === "string") {
          parts.push(item.text);
        }
      }
    }
    return { text: parts.join("\n"), isError: record.isError === true };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll("The MCP server connection was closed.");
    try {
      this.proc.kill("SIGKILL");
    } catch {
      // Process already gone.
    }
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private write(message: unknown): void {
    if (this.closed) return;
    const stdin = this.proc.stdin as
      | { write: (text: string) => unknown; flush?: () => unknown }
      | undefined;
    if (!stdin || typeof stdin.write !== "function") return;
    stdin.write(`${JSON.stringify(message)}\n`);
    const flushed = stdin.flush?.();
    if (flushed && typeof (flushed as Promise<unknown>).catch === "function") {
      void (flushed as Promise<unknown>).catch(() => {});
    }
  }

  private request(method: string, params: unknown): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new McpError("closed", "The MCP server connection is closed."));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpError("timeout", `The MCP server did not answer ${method} in time.`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private async readLoop(): Promise<void> {
    const stdout = this.proc.stdout as ReadableStream<Uint8Array>;
    const reader = stdout.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        this.buffer += decoder.decode(value, { stream: true });
        let newline = this.buffer.indexOf("\n");
        while (newline >= 0) {
          const line = this.buffer.slice(0, newline).trim();
          this.buffer = this.buffer.slice(newline + 1);
          newline = this.buffer.indexOf("\n");
          if (line.length > 0) this.handleLine(line);
        }
      }
    } catch {
      // Stream closed by a kill. Pending requests fail below.
    } finally {
      reader.releaseLock();
    }
    this.closed = true;
    this.failAll("The MCP server closed its output.");
  }

  private handleLine(line: string): void {
    let message: McpMessage;
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed === null || typeof parsed !== "object") return;
      message = parsed as McpMessage;
    } catch {
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      pending.reject(
        new McpError(
          "server_error",
          typeof message.error.message === "string"
            ? message.error.message
            : "The MCP server returned an error.",
        ),
      );
      return;
    }
    pending.resolve(message.result ?? null);
  }

  private failAll(message: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new McpError("closed", message));
      this.pending.delete(id);
    }
  }
}

async function withSession<T>(
  config: McpServerConfig,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  fn: (session: McpSession) => Promise<T>,
): Promise<T> {
  const session = McpSession.start(config, { cwd, timeoutMs });
  const onAbort = (): void => session.close();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await session.initialize();
    return await fn(session);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    session.close();
  }
}

function safeName(text: string): string {
  return text.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
}

function toJsonSchema(raw: Record<string, unknown>): JsonSchema {
  const properties =
    raw.properties !== null && typeof raw.properties === "object" && !Array.isArray(raw.properties)
      ? (raw.properties as Record<string, Record<string, unknown>>)
      : {};
  const required = Array.isArray(raw.required)
    ? raw.required.filter((item): item is string => typeof item === "string")
    : undefined;
  return {
    type: "object",
    properties,
    ...(required && required.length > 0 ? { required } : {}),
    ...(raw.additionalProperties === false ? { additionalProperties: false } : {}),
  };
}

/**
 * Wrap one MCP tool as a KiaTool. It runs as an `execute` action with the
 * synthetic command text `mcp <server> <tool>`, so the normal permission
 * engine decides: Suggest denies, Ask and Auto-Edit ask for approval, and
 * Full-Auto allows. Every call is audited by ToolRegistry like other tools.
 */
export function mcpTool(
  serverName: string,
  config: McpServerConfig,
  info: McpToolInfo,
  options: { cwd: string; timeoutMs?: number },
): KiaTool {
  const name = `mcp__${safeName(serverName)}__${safeName(info.name)}`;
  const description =
    info.description.trim().length > 0
      ? `[MCP ${serverName}] ${info.description.trim().slice(0, 400)}`
      : `[MCP ${serverName}] Tool ${info.name}`;
  const timeoutMs = Math.max(1000, options.timeoutMs ?? 30_000);
  return {
    name,
    description,
    parameters: toJsonSchema(info.inputSchema),
    action: "execute",
    timeoutMs,
    permission: () =>
      Promise.resolve(
        ok({
          tool: name,
          action: "execute" as const,
          command: `mcp ${serverName} ${info.name}`,
        }),
      ),
    async execute(input, context) {
      try {
        const result = await withSession(
          config,
          options.cwd,
          timeoutMs,
          context.signal,
          (session) => session.callTool(info.name, input),
        );
        if (context.signal.aborted) return errorOutcome("The MCP tool call was cancelled.");
        if (result.isError) {
          return errorOutcome(
            result.text.length > 0 ? result.text : "The MCP tool reported an error.",
          );
        }
        return okOutcome(result.text.length > 0 ? result.text : "(no output)");
      } catch (cause) {
        return errorOutcome(cause instanceof Error ? cause.message : String(cause));
      }
    },
  };
}

/**
 * Start each MCP server once, read its tool list, and wrap the tools. A broken
 * server is reported in `errors` and skipped.
 */
export async function discoverMcpTools(
  servers: Record<string, McpServerConfig>,
  options: { cwd: string; timeoutMs?: number },
): Promise<{ tools: KiaTool[]; errors: string[] }> {
  const tools: KiaTool[] = [];
  const errors: string[] = [];
  for (const [serverName, config] of Object.entries(servers)) {
    try {
      const infos = await withSession(
        config,
        options.cwd,
        options.timeoutMs ?? 10_000,
        undefined,
        (session) => session.listTools(),
      );
      for (const info of infos) tools.push(mcpTool(serverName, config, info, options));
    } catch (cause) {
      errors.push(
        `MCP server "${serverName}": ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }
  return { tools, errors };
}
