import type { KiaDatabase } from "./database.ts";

/** Key-value application settings stored as text. */
export class SettingsStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  get(key: string): string | undefined {
    const row = this.database.db
      .query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?")
      .get(key);
    return row?.value;
  }

  /** Read a JSON setting. Returns `fallback` when missing or not valid JSON. */
  getJson<T>(key: string, fallback: T): T {
    const raw = this.get(key);
    if (raw === undefined) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  set(key: string, value: string): void {
    this.database.db
      .query(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, new Date().toISOString());
  }

  setJson(key: string, value: unknown): void {
    this.set(key, JSON.stringify(value));
  }

  delete(key: string): boolean {
    const result = this.database.db.query("DELETE FROM settings WHERE key = ?").run(key);
    return result.changes > 0;
  }

  all(): Record<string, string> {
    const rows = this.database.db
      .query<{ key: string; value: string }, []>("SELECT key, value FROM settings ORDER BY key")
      .all();
    const out: Record<string, string> = {};
    for (const row of rows) out[row.key] = row.value;
    return out;
  }
}
