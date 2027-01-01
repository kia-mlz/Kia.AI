export type DiffOpType = "equal" | "insert" | "delete";

export interface DiffOp {
  type: DiffOpType;
  line: string;
}

export interface FileChangePreview {
  path: string;
  kind: "create" | "modify" | "unchanged";
  additions: number;
  deletions: number;
  /** Unified diff text. Empty for an unchanged file. */
  diff: string;
  before: string | null;
  after: string;
}

const MAX_LCS_CELLS = 4_000_000;

/**
 * Line diff. Uses an LCS table when the files are small enough; for very
 * large files it falls back to "delete all, insert all", which is correct but
 * less pretty.
 */
export function diffLines(before: readonly string[], after: readonly string[]): DiffOp[] {
  const n = before.length;
  const m = after.length;
  if (n * m > MAX_LCS_CELLS) {
    return [
      ...before.map((line): DiffOp => ({ type: "delete", line })),
      ...after.map((line): DiffOp => ({ type: "insert", line })),
    ];
  }
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const here = i * width + j;
      if (before[i] === after[j]) {
        table[here] = (table[(i + 1) * width + (j + 1)] ?? 0) + 1;
      } else {
        const down = table[(i + 1) * width + j] ?? 0;
        const right = table[i * width + (j + 1)] ?? 0;
        table[here] = Math.max(down, right);
      }
    }
  }
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const a = before[i];
    const b = after[j];
    if (a === b && a !== undefined) {
      ops.push({ type: "equal", line: a });
      i++;
      j++;
    } else {
      const down = table[(i + 1) * width + j] ?? 0;
      const right = table[i * width + (j + 1)] ?? 0;
      if (down >= right) {
        ops.push({ type: "delete", line: a ?? "" });
        i++;
      } else {
        ops.push({ type: "insert", line: b ?? "" });
        j++;
      }
    }
  }
  while (i < n) {
    ops.push({ type: "delete", line: before[i] ?? "" });
    i++;
  }
  while (j < m) {
    ops.push({ type: "insert", line: after[j] ?? "" });
    j++;
  }
  return ops;
}

/** Build a unified diff preview for one file. */
export function unifiedDiff(
  path: string,
  before: string | null,
  after: string,
  context = 3,
): FileChangePreview {
  if (before === after) {
    return { path, kind: "unchanged", additions: 0, deletions: 0, diff: "", before, after };
  }
  const beforeLines = before === null ? [] : splitLines(before);
  const afterLines = splitLines(after);
  const ops = diffLines(beforeLines, afterLines);
  const additions = ops.filter((op) => op.type === "insert").length;
  const deletions = ops.filter((op) => op.type === "delete").length;
  const kind = before === null ? "create" : "modify";
  const header = [`--- ${before === null ? "/dev/null" : `a/${path}`}`, `+++ b/${path}`];
  const hunks = buildHunks(ops, context);
  const diff = [...header, ...hunks].join("\n");
  return { path, kind, additions, deletions, diff, before, after };
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split(/\r?\n/);
  // A trailing newline produces one empty last item. Keep the file's lines clean.
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function buildHunks(ops: readonly DiffOp[], context: number): string[] {
  const changed: number[] = [];
  ops.forEach((op, index) => {
    if (op.type !== "equal") changed.push(index);
  });
  if (changed.length === 0) return [];
  const ranges: Array<[number, number]> = [];
  for (const index of changed) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length - 1, index + context);
    const last = ranges.at(-1);
    if (last && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      ranges.push([start, end]);
    }
  }
  const lines: string[] = [];
  for (const [start, end] of ranges) {
    let oldLine = 1;
    let newLine = 1;
    for (let k = 0; k < start; k++) {
      const op = ops[k];
      if (op && op.type !== "insert") oldLine++;
      if (op && op.type !== "delete") newLine++;
    }
    const body: string[] = [];
    let oldCount = 0;
    let newCount = 0;
    for (let k = start; k <= end; k++) {
      const op = ops[k];
      if (!op) continue;
      if (op.type === "equal") {
        body.push(` ${op.line}`);
        oldCount++;
        newCount++;
      } else if (op.type === "delete") {
        body.push(`-${op.line}`);
        oldCount++;
      } else {
        body.push(`+${op.line}`);
        newCount++;
      }
    }
    const oldStart = oldCount === 0 ? oldLine - 1 : oldLine;
    const newStart = newCount === 0 ? newLine - 1 : newLine;
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    lines.push(...body);
  }
  return lines;
}

/** Short form for terminal output: keep at most `maxLines` diff lines. */
export function truncateDiff(diff: string, maxLines = 120): string {
  const lines = diff.split("\n");
  if (lines.length <= maxLines) return diff;
  return `${lines.slice(0, maxLines).join("\n")}\n... (${lines.length - maxLines} more diff lines)`;
}
