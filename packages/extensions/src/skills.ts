import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** One skill: a short name, a one-line description, and instruction text. */
export interface Skill {
  name: string;
  description: string;
  body: string;
  path: string;
}

const SKILL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * Parse a skill Markdown file:
 *
 *   ---
 *   name: short-name
 *   description: one line
 *   ---
 *   body text
 */
export function parseSkill(text: string, path: string): Skill | undefined {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return undefined;
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return undefined;
  const header = normalized.slice(4, end);
  const rest = normalized.slice(end + 4).replace(/^[^\n]*\n?/, "");
  let name = "";
  let description = "";
  for (const line of header.split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "name") name = value;
    if (key === "description") description = value;
  }
  const body = rest.trim();
  if (!SKILL_NAME.test(name)) return undefined;
  if (description.length === 0 || body.length === 0) return undefined;
  return { name, description, body, path };
}

/** Read every `*.md` skill file in each folder. Missing folders are skipped. */
export async function discoverSkills(
  dirs: readonly string[],
): Promise<{ skills: Skill[]; errors: string[] }> {
  const skills: Skill[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    entries.sort();
    for (const entry of entries) {
      if (!entry.endsWith(".md")) continue;
      const path = join(dir, entry);
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch (cause) {
        errors.push(
          `Cannot read ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
        continue;
      }
      const skill = parseSkill(text, path);
      if (!skill) {
        errors.push(
          `Invalid skill file (needs name and description in front matter and a body): ${path}`,
        );
        continue;
      }
      if (seen.has(skill.name)) {
        errors.push(`Duplicate skill name "${skill.name}" in ${path}; the first one is used.`);
        continue;
      }
      seen.add(skill.name);
      skills.push(skill);
    }
  }
  return { skills, errors };
}

/**
 * Build the system prompt block that lists the skills. Bodies are included up
 * to `maxChars`; skills after the limit are listed by name and description
 * only.
 */
export function skillsPrompt(skills: readonly Skill[], maxChars = 6000): string {
  if (skills.length === 0) return "";
  const lines: string[] = [
    "Skills the user made available. Follow a skill when the task matches its description.",
  ];
  let used = lines[0]?.length ?? 0;
  for (const skill of skills) {
    const short = `- ${skill.name}: ${skill.description}`;
    const full = `${short}\n${skill.body}`;
    if (used + full.length <= maxChars) {
      lines.push(full);
      used += full.length;
    } else {
      lines.push(short);
      used += short.length;
    }
  }
  return lines.join("\n\n");
}
