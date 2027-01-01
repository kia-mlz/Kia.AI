/**
 * Admin tool for the cloud API gateway development server.
 *
 * There is no open sign-up. An operator creates accounts and keys on the
 * server's own database file.
 *
 * Usage:
 *   bun apps/cloud-api/src/admin.ts create-user <tenant> <email> <password>
 *   bun apps/cloud-api/src/admin.ts create-key <email> [label]
 *   bun apps/cloud-api/src/admin.ts list-keys <email>
 *   bun apps/cloud-api/src/admin.ts revoke-key <email> <key-id>
 *   bun apps/cloud-api/src/admin.ts list-sessions <email>
 *   bun apps/cloud-api/src/admin.ts revoke-session <email> <session-id>
 *
 * Database: `KIA_CLOUD_DB` or `$KIA_HOME/cloud.sqlite`.
 */
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { kiaHome } from "@kia/shared";
import { AuthStore, KiaDatabase } from "@kia/storage";

const args = process.argv.slice(2);
const command = args[0] ?? "help";

function usage(): number {
  console.log(
    [
      "Usage:",
      "  create-user <tenant> <email> <password>",
      "  create-key <email> [label]",
      "  list-keys <email>",
      "  revoke-key <email> <key-id>",
      "  list-sessions <email>",
      "  revoke-session <email> <session-id>",
    ].join("\n"),
  );
  return command === "help" ? 0 : 2;
}

if (command === "help" || args.length < 2) {
  process.exit(usage());
}

const dbPath = process.env.KIA_CLOUD_DB?.trim() || join(kiaHome(), "cloud.sqlite");
if (dbPath !== ":memory:") mkdirSync(dirname(resolve(dbPath)), { recursive: true });
const database = KiaDatabase.open({ path: dbPath });
database.migrate();
const auth = new AuthStore(database);

async function main(): Promise<number> {
  switch (command) {
    case "create-user": {
      const [, tenant, email, password] = args;
      if (!tenant || !email || !password) return usage();
      const result = await auth.createUser({ tenantId: tenant, email, password });
      if (!result.ok) {
        console.error(`Error: ${result.message}`);
        return 1;
      }
      console.log(`Created user ${result.user.email} in tenant ${result.user.tenantId}`);
      console.log(`User id: ${result.user.id}`);
      return 0;
    }
    case "create-key": {
      const [, email, label] = args;
      if (!email) return usage();
      const user = auth.findUserByEmail(email);
      if (!user) {
        console.error("Error: no user with this email.");
        return 1;
      }
      const result = auth.createApiKey(user.id, label ?? "");
      if (!result.ok) {
        console.error(`Error: ${result.message}`);
        return 1;
      }
      console.log(`Created API key ${result.id} for ${user.email}`);
      console.log(`Key (shown once, store it safely): ${result.key}`);
      return 0;
    }
    case "list-keys": {
      const [, email] = args;
      if (!email) return usage();
      const user = auth.findUserByEmail(email);
      if (!user) {
        console.error("Error: no user with this email.");
        return 1;
      }
      const keys = auth.listApiKeys(user.id);
      if (keys.length === 0) {
        console.log("No API keys.");
        return 0;
      }
      for (const key of keys) {
        console.log(
          `${key.id}  ${key.revokedAt ? "revoked" : "active"}  label=${key.label || "-"}  lastUsed=${key.lastUsedAt ?? "-"}`,
        );
      }
      return 0;
    }
    case "revoke-key": {
      const [, email, keyId] = args;
      if (!email || !keyId) return usage();
      const user = auth.findUserByEmail(email);
      if (!user) {
        console.error("Error: no user with this email.");
        return 1;
      }
      const revoked = auth.revokeApiKey(user.id, keyId);
      console.log(revoked ? `Revoked key ${keyId}.` : "No active key with this id for that user.");
      return revoked ? 0 : 1;
    }
    case "list-sessions": {
      const [, email] = args;
      if (!email) return usage();
      const user = auth.findUserByEmail(email);
      if (!user) {
        console.error("Error: no user with this email.");
        return 1;
      }
      const sessions = auth.listSessions(user.id);
      if (sessions.length === 0) {
        console.log("No sessions.");
        return 0;
      }
      for (const session of sessions) {
        console.log(
          `${session.id}  ${session.revokedAt ? "revoked" : "active"}  device=${session.deviceName || "-"}  expires=${session.expiresAt}  lastUsed=${session.lastUsedAt ?? "-"}`,
        );
      }
      return 0;
    }
    case "revoke-session": {
      const [, email, sessionId] = args;
      if (!email || !sessionId) return usage();
      const user = auth.findUserByEmail(email);
      if (!user) {
        console.error("Error: no user with this email.");
        return 1;
      }
      const revoked = auth.revokeSessionById(user.id, sessionId);
      console.log(
        revoked ? `Revoked session ${sessionId}.` : "No active session with this id for that user.",
      );
      return revoked ? 0 : 1;
    }
    default:
      return usage();
  }
}

const code = await main();
database.close();
process.exit(code);
