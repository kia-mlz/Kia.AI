import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyChanges,
  ChangeError,
  type ChangeRequest,
  diffLines,
  previewFromToolCall,
  proposeChanges,
  truncateDiff,
  unifiedDiff,
} from "../src/index.ts";

let ws: string;

beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "kia-coding-"));
  writeFileSync(join(ws, "app.ts"), "line one\nline two\nline three\nline four\nline five\n");
});

afterEach(() => {
  rmSync(ws, { recursive: true, force: true });
});

describe("diff", () => {
  test("diffLines finds equal, inserted, and deleted lines", () => {
    const ops = diffLines(["a", "b", "c"], ["a", "x", "c", "d"]);
    expect(ops.filter((o) => o.type === "equal").map((o) => o.line)).toEqual(["a", "c"]);
    expect(ops.filter((o) => o.type === "insert").map((o) => o.line)).toEqual(["x", "d"]);
    expect(ops.filter((o) => o.type === "delete").map((o) => o.line)).toEqual(["b"]);
  });

  test("unifiedDiff for a new file shows /dev/null and additions", () => {
    const preview = unifiedDiff("new.txt", null, "hello\nworld\n");
    expect(preview.kind).toBe("create");
    expect(preview.additions).toBe(2);
    expect(preview.deletions).toBe(0);
    expect(preview.diff).toContain("--- /dev/null");
    expect(preview.diff).toContain("+++ b/new.txt");
    expect(preview.diff).toContain("@@ -0,0 +1,2 @@");
    expect(preview.diff).toContain("+hello");
  });

  test("unifiedDiff for a change has context lines and correct counts", () => {
    const before = "a\nb\nc\nd\ne\nf\ng\nh\n";
    const after = "a\nb\nc\nd\nE\nf\ng\nh\n";
    const preview = unifiedDiff("file.txt", before, after);
    expect(preview.kind).toBe("modify");
    expect(preview.additions).toBe(1);
    expect(preview.deletions).toBe(1);
    expect(preview.diff).toContain("-e");
    expect(preview.diff).toContain("+E");
    expect(preview.diff).toContain(" d");
    expect(preview.diff).toContain(" f");
    expect(preview.diff).toContain("@@ -2,7 +2,7 @@");
  });

  test("unifiedDiff reports an unchanged file", () => {
    const preview = unifiedDiff("file.txt", "same\n", "same\n");
    expect(preview.kind).toBe("unchanged");
    expect(preview.diff).toBe("");
    expect(preview.additions).toBe(0);
  });

  test("truncateDiff keeps short diffs and cuts long ones", () => {
    expect(truncateDiff("a\nb", 10)).toBe("a\nb");
    const long = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const cut = truncateDiff(long, 5);
    expect(cut.split("\n")).toHaveLength(6);
    expect(cut).toContain("15 more diff lines");
  });
});

describe("proposeChanges", () => {
  test("proposes a write to a new file and an edit to an existing file", async () => {
    const requests: ChangeRequest[] = [
      { kind: "edit", path: "app.ts", oldString: "line three", newString: "line 3" },
      { kind: "write", path: "notes/new.md", content: "# Hi\n" },
    ];
    const result = await proposeChanges(ws, requests);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((c) => `${c.kind}:${c.path}`)).toEqual([
      "modify:app.ts",
      "create:notes/new.md",
    ]);
    const edit = result.value[0];
    expect(edit?.preview.diff).toContain("-line three");
    expect(edit?.preview.diff).toContain("+line 3");
    expect(edit?.beforeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(edit?.afterHash).not.toBe(edit?.beforeHash);
    const created = result.value[1];
    expect(created?.beforeHash).toBeNull();
    // Nothing was written by propose.
    expect(readFileSync(join(ws, "app.ts"), "utf8")).toContain("line three");
  });

  test("replace_all replaces every occurrence in the preview", async () => {
    writeFileSync(join(ws, "dup.txt"), "same same\n");
    const result = await proposeChanges(ws, [
      { kind: "edit", path: "dup.txt", oldString: "same", newString: "new", replaceAll: true },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value[0]?.preview.after).toBe("new new\n");
  });

  test("rejects traversal, secret files, and invalid edits", async () => {
    const outside = await proposeChanges(ws, [
      { kind: "write", path: "../evil.txt", content: "x" },
    ]);
    expect(outside.ok).toBe(false);
    if (!outside.ok) expect(outside.error.code).toBe("outside_workspace");

    const secret = await proposeChanges(ws, [{ kind: "write", path: ".env", content: "K=V" }]);
    expect(secret.ok).toBe(false);
    if (!secret.ok) expect(secret.error.code).toBe("secret_file");

    const missing = await proposeChanges(ws, [
      { kind: "edit", path: "app.ts", oldString: "not there", newString: "x" },
    ]);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("invalid_edit");

    const same = await proposeChanges(ws, [
      { kind: "edit", path: "app.ts", oldString: "line one", newString: "line one" },
    ]);
    expect(same.ok).toBe(false);

    const notFound = await proposeChanges(ws, [
      { kind: "edit", path: "nope.ts", oldString: "a", newString: "b" },
    ]);
    expect(notFound.ok).toBe(false);
  });

  test("one bad request fails the whole set", async () => {
    const result = await proposeChanges(ws, [
      { kind: "write", path: "good.txt", content: "ok" },
      { kind: "write", path: ".ssh/id_rsa", content: "bad" },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("secret_file");
  });
});

describe("applyChanges", () => {
  test("needs approval, then writes the approved changes", async () => {
    const proposed = await proposeChanges(ws, [
      { kind: "edit", path: "app.ts", oldString: "line two", newString: "line 2" },
      { kind: "write", path: "add.txt", content: "new file\n" },
    ]);
    if (!proposed.ok) throw new Error("propose failed");
    const rejected = await applyChanges(ws, proposed.value, { approved: false });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error.code).toBe("approval_required");
    expect(readFileSync(join(ws, "app.ts"), "utf8")).toContain("line two");

    const applied = await applyChanges(ws, proposed.value, { approved: true });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.value.map((c) => `${c.kind}:${c.path}`)).toEqual([
        "modify:app.ts",
        "create:add.txt",
      ]);
      expect(applied.value[0]?.additions).toBe(1);
    }
    expect(readFileSync(join(ws, "app.ts"), "utf8")).toContain("line 2");
    expect(readFileSync(join(ws, "add.txt"), "utf8")).toBe("new file\n");
  });

  test("refuses to overwrite a file that changed after the preview", async () => {
    const proposed = await proposeChanges(ws, [
      { kind: "edit", path: "app.ts", oldString: "line two", newString: "agent text" },
    ]);
    if (!proposed.ok) throw new Error("propose failed");
    // The user edits the file while the diff is on screen.
    writeFileSync(join(ws, "app.ts"), "user edit\n");
    const applied = await applyChanges(ws, proposed.value, { approved: true });
    expect(applied.ok).toBe(false);
    if (!applied.ok) {
      expect(applied.error).toBeInstanceOf(ChangeError);
      expect(applied.error.code).toBe("conflict");
    }
    // The user's edit is kept.
    expect(readFileSync(join(ws, "app.ts"), "utf8")).toBe("user edit\n");
  });

  test("a conflict in one file stops every write in the set", async () => {
    const proposed = await proposeChanges(ws, [
      { kind: "write", path: "first.txt", content: "one" },
      { kind: "write", path: "second.txt", content: "two" },
    ]);
    if (!proposed.ok) throw new Error("propose failed");
    // "first.txt" now exists, so a planned create is a conflict.
    writeFileSync(join(ws, "first.txt"), "appeared");
    const applied = await applyChanges(ws, proposed.value, { approved: true });
    expect(applied.ok).toBe(false);
    await expect(Bun.file(join(ws, "second.txt")).exists()).resolves.toBe(false);
  });
});

describe("previewFromToolCall", () => {
  test("builds a preview for write_file and edit_file tool calls", async () => {
    const edit = await previewFromToolCall(ws, {
      id: "1",
      name: "edit_file",
      arguments: { path: "app.ts", old_string: "line four", new_string: "line 4" },
    });
    expect(edit?.ok).toBe(true);
    if (edit?.ok) {
      expect(edit.value.preview.diff).toContain("-line four");
      expect(edit.value.preview.diff).toContain("+line 4");
    }
    const write = await previewFromToolCall(ws, {
      id: "2",
      name: "write_file",
      arguments: { path: "new.txt", content: "x" },
    });
    expect(write?.ok).toBe(true);
    if (write?.ok) expect(write.value.kind).toBe("create");
  });

  test("returns undefined for other tools and an error for a bad edit", async () => {
    const read = await previewFromToolCall(ws, {
      id: "3",
      name: "read_file",
      arguments: { path: "app.ts" },
    });
    expect(read).toBeUndefined();
    const bad = await previewFromToolCall(ws, {
      id: "4",
      name: "edit_file",
      arguments: { path: "app.ts", old_string: "missing", new_string: "x" },
    });
    expect(bad?.ok).toBe(false);
    if (bad && !bad.ok) expect(bad.error.code).toBe("invalid_edit");
  });
});
