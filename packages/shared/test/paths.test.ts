import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  artifactsDir,
  configPath,
  databasePath,
  KIA_HOME_ENV,
  kiaHome,
  projectMemoryPath,
} from "../src/index.ts";
import { err, ok, toError } from "../src/result.ts";

describe("kiaHome", () => {
  test("defaults to ~/.kia", () => {
    expect(kiaHome({})).toBe(join(homedir(), ".kia"));
  });

  test("uses KIA_HOME when it is set", () => {
    expect(kiaHome({ [KIA_HOME_ENV]: "/tmp/kia-test-home" })).toBe("/tmp/kia-test-home");
  });

  test("resolves a relative KIA_HOME to an absolute path", () => {
    expect(kiaHome({ [KIA_HOME_ENV]: "relative/kia" })).toBe(resolve("relative/kia"));
  });

  test("ignores an empty or blank KIA_HOME", () => {
    expect(kiaHome({ [KIA_HOME_ENV]: "" })).toBe(join(homedir(), ".kia"));
    expect(kiaHome({ [KIA_HOME_ENV]: "   " })).toBe(join(homedir(), ".kia"));
  });
});

describe("derived paths", () => {
  test("are placed under the given home", () => {
    const home = "/tmp/kia-home";
    expect(configPath(home)).toBe("/tmp/kia-home/config.toml");
    expect(databasePath(home)).toBe("/tmp/kia-home/kia.sqlite");
    expect(artifactsDir(home)).toBe("/tmp/kia-home/artifacts");
  });

  test("project memory file is at the workspace root", () => {
    expect(projectMemoryPath("/tmp/project")).toBe("/tmp/project/KIA.md");
  });
});

describe("Result helpers", () => {
  test("ok wraps a value", () => {
    expect(ok(42)).toEqual({ ok: true, value: 42 });
  });

  test("err wraps an error", () => {
    const error = new Error("boom");
    expect(err(error)).toEqual({ ok: false, error });
  });

  test("toError keeps Error instances and wraps other values", () => {
    const error = new Error("keep");
    expect(toError(error)).toBe(error);
    expect(toError("text").message).toBe("text");
    expect(toError({ code: 1 }).message).toBe('{"code":1}');
  });
});
