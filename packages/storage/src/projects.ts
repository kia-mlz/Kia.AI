import { randomUUID } from "node:crypto";
import { err, ok, type Result } from "@kia/shared";
import type { KiaDatabase } from "./database.ts";

export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface CreateProjectInput {
  name: string;
  path: string;
  description?: string;
}

export type ProjectError = "empty_name" | "empty_path" | "duplicate_path" | "not_found";

export class ProjectStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  create(input: CreateProjectInput): Result<ProjectRecord, ProjectError> {
    const name = input.name.trim();
    const path = input.path.trim();
    if (name.length === 0) return err("empty_name");
    if (path.length === 0) return err("empty_path");
    const existing = this.findByPath(path);
    if (existing) return err("duplicate_path");
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database.db
      .query(
        "INSERT INTO projects (id, name, path, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, name, path, input.description ?? "", now, now);
    return ok({
      id,
      name,
      path,
      description: input.description ?? "",
      createdAt: now,
      updatedAt: now,
    });
  }

  get(id: string): ProjectRecord | undefined {
    const row = this.database.db
      .query<ProjectRow, [string]>("SELECT * FROM projects WHERE id = ?")
      .get(id);
    return row ? toProject(row) : undefined;
  }

  findByPath(path: string): ProjectRecord | undefined {
    const row = this.database.db
      .query<ProjectRow, [string]>("SELECT * FROM projects WHERE path = ?")
      .get(path.trim());
    return row ? toProject(row) : undefined;
  }

  list(): ProjectRecord[] {
    return this.database.db
      .query<ProjectRow, []>("SELECT * FROM projects ORDER BY updated_at DESC, name ASC")
      .all()
      .map(toProject);
  }

  update(
    id: string,
    changes: { name?: string; description?: string },
  ): Result<ProjectRecord, ProjectError> {
    const current = this.get(id);
    if (!current) return err("not_found");
    const name = changes.name === undefined ? current.name : changes.name.trim();
    if (name.length === 0) return err("empty_name");
    const description = changes.description ?? current.description;
    const now = new Date().toISOString();
    this.database.db
      .query("UPDATE projects SET name = ?, description = ?, updated_at = ? WHERE id = ?")
      .run(name, description, now, id);
    return ok({ ...current, name, description, updatedAt: now });
  }

  delete(id: string): boolean {
    const result = this.database.db.query("DELETE FROM projects WHERE id = ?").run(id);
    return result.changes > 0;
  }
}

function toProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
