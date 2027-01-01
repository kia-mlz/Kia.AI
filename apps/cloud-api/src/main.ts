/**
 * Kia.AI cloud API gateway, development server (contract v1).
 *
 * This server runs the gateway code from `gateway.ts` on Bun. It is the first
 * step of the cloud backend foundation: authentication by API key, tenant
 * scope, rate limits, monthly token quota, usage events, SSE chat streaming,
 * and embeddings. The inference backend is either the local development engine
 * (`KIA_CLOUD_BACKEND=native`) or a clearly marked echo backend
 * (`KIA_CLOUD_BACKEND=dev-echo`, the default). It is not a production GPU
 * deployment.
 *
 * Environment:
 * - KIA_CLOUD_KEYS            required, `key:tenant,key2:tenant2`
 * - KIA_CLOUD_HOST            default 127.0.0.1
 * - KIA_CLOUD_PORT            default 8790
 * - KIA_CLOUD_DB              default `$KIA_HOME/cloud.sqlite`
 * - KIA_CLOUD_BACKEND         `dev-echo` (default) or `native`
 * - KIA_CLOUD_RPM             requests per tenant per minute, default 60
 * - KIA_CLOUD_MONTHLY_TOKEN_QUOTA  monthly token quota per tenant, default none
 * - KIA_CLOUD_PUBLIC_URL      base URL in account email links, default http://127.0.0.1:8790
 */
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { NativeProvider } from "@kia/engine";
import type { EmbeddingProvider, ModelProvider } from "@kia/providers";
import { kiaHome } from "@kia/shared";
import { AuthStore, KiaDatabase, UsageStore } from "@kia/storage";
import { DevEchoProvider } from "./dev-echo.ts";
import { createGateway } from "./gateway.ts";
import { DevMailer } from "./mail.ts";

function parseKeys(raw: string): Map<string, string> {
  const keys = new Map<string, string>();
  for (const item of raw.split(",")) {
    const trimmed = item.trim();
    if (trimmed.length === 0) continue;
    const cut = trimmed.indexOf(":");
    if (cut <= 0 || cut === trimmed.length - 1) {
      throw new Error("Each KIA_CLOUD_KEYS entry must look like `key:tenant`.");
    }
    keys.set(trimmed.slice(0, cut), trimmed.slice(cut + 1));
  }
  return keys;
}

function positiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined;
}

const rawKeys = process.env.KIA_CLOUD_KEYS?.trim();
if (!rawKeys) {
  console.error("Error: KIA_CLOUD_KEYS is required, for example `devkey:dev`.");
  process.exit(1);
}
const keys = parseKeys(rawKeys);
if (keys.size === 0) {
  console.error("Error: KIA_CLOUD_KEYS has no entries.");
  process.exit(1);
}

const home = kiaHome();
const host = process.env.KIA_CLOUD_HOST?.trim() || "127.0.0.1";
const port = positiveInt(process.env.KIA_CLOUD_PORT) ?? 8790;

let provider: (ModelProvider & Partial<EmbeddingProvider>) | undefined;
let closeProvider: (() => Promise<void>) | undefined;
if (process.env.KIA_CLOUD_BACKEND?.trim() === "native") {
  const native = new NativeProvider({ home });
  provider = native;
  closeProvider = () => native.close();
} else {
  provider = new DevEchoProvider();
}

const dbPath = process.env.KIA_CLOUD_DB?.trim() || join(home, "cloud.sqlite");
if (dbPath !== ":memory:") mkdirSync(dirname(resolve(dbPath)), { recursive: true });
const database = KiaDatabase.open({ path: dbPath });
database.migrate();
const usage = new UsageStore(database);
const auth = new AuthStore(database);
const rpm = positiveInt(process.env.KIA_CLOUD_RPM);
const quota = positiveInt(process.env.KIA_CLOUD_MONTHLY_TOKEN_QUOTA);

const publicUrl = process.env.KIA_CLOUD_PUBLIC_URL?.trim() || undefined;
const mailer = new DevMailer();

const gateway = createGateway({
  keys,
  provider,
  usage,
  auth,
  mailer,
  ...(publicUrl !== undefined ? { publicUrl } : {}),
  limits: {
    ...(rpm !== undefined ? { requestsPerMinute: rpm } : {}),
    ...(quota !== undefined ? { monthlyTokenQuota: quota } : {}),
  },
});

const server = Bun.serve({
  hostname: host,
  port,
  idleTimeout: 120,
  fetch: (request) => gateway.fetch(request),
});

console.log(`Kia.AI cloud API gateway on http://${host}:${server.port}`);
console.log(`Contract: v1  version: ${gateway.version}`);
console.log(
  `Backend: ${provider.id}${provider.id === "dev-echo" ? " (development echo, no model)" : ""}`,
);
console.log(`Tenants: ${new Set(keys.values()).size}  keys: ${keys.size}`);
console.log(`Database: ${database.path} (schema ${database.schemaVersion})`);
console.log("Accounts: /v1/auth/* enabled (users, API keys, rotating device sessions)");
console.log("Mail: dev mailer (verification and reset links are printed here)");
console.log(
  `Limits: ${rpm ?? 60} requests/minute per tenant; ${
    quota !== undefined ? `${quota} tokens/month per tenant` : "no monthly token quota"
  }`,
);

const shutdown = async (): Promise<void> => {
  await server.stop(true);
  if (closeProvider) await closeProvider().catch(() => {});
  database.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
