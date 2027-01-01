import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryAuditLog } from "@kia/permissions";
import { KiaDatabase, MediaJobStore } from "@kia/storage";
import {
  FakeMediaBackend,
  type MediaBackend,
  MediaQueue,
  UnavailableMediaBackend,
} from "../src/index.ts";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kia-media-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function memoryDatabase(): KiaDatabase {
  const database = KiaDatabase.open({ path: ":memory:" });
  database.migrate();
  return database;
}

describe("UnavailableMediaBackend", () => {
  test("reports no capabilities and clear unsupported errors for every action", async () => {
    const backend: MediaBackend = new UnavailableMediaBackend();
    expect(backend.capabilities()).toEqual({
      imageGeneration: false,
      imageEdit: false,
      imageUnderstanding: false,
      audioTranscription: false,
      videoGeneration: false,
    });
    const health = await backend.healthCheck();
    expect(health.ok && health.value.ok).toBe(false);

    const calls = [
      backend.generateImage({ prompt: "cat", outputDir: tempDir() }),
      backend.editImage({ inputPath: "/x.png", instruction: "make blue", outputDir: tempDir() }),
      backend.understandImage({ inputPath: "/x.png" }),
      backend.transcribeAudio({ inputPath: "/x.wav" }),
      backend.generateVideo({ prompt: "cat", outputDir: tempDir() }),
    ];
    const labels = [
      "Image generation",
      "Image edit",
      "Image understanding",
      "Audio transcription",
      "Video generation",
    ];
    const results = await Promise.all(calls);
    for (const [index, result] of results.entries()) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("unsupported");
        expect(result.error.message).toContain(labels[index] ?? "");
        expect(result.error.message).toContain("not available");
        expect(result.error.recovery.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("FakeMediaBackend", () => {
  test("generates a visibly fake image file and reuses the name for the same prompt", async () => {
    const dir = tempDir();
    const backend = new FakeMediaBackend();
    expect(backend.capabilities()).toEqual({
      imageGeneration: true,
      imageEdit: true,
      imageUnderstanding: true,
      audioTranscription: true,
      videoGeneration: false,
    });
    const first = await backend.generateImage({ prompt: "a red cat", outputDir: dir });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.mime).toBe("image/svg+xml");
    expect(first.value.backend).toBe("fake");
    expect(existsSync(first.value.path)).toBe(true);
    const svg = readFileSync(first.value.path, "utf8");
    expect(svg).toContain("FAKE IMAGE");
    expect(svg).toContain("a red cat");
    expect(svg).toContain("Not a real result");

    const again = await backend.generateImage({ prompt: "a red cat", outputDir: dir });
    expect(again.ok && again.value.path).toBe(first.value.path);
    const other = await backend.generateImage({ prompt: "a blue dog", outputDir: dir });
    expect(other.ok && other.value.path !== first.value.path).toBe(true);
  });

  test("validates prompts and input files with clear errors", async () => {
    const dir = tempDir();
    const backend = new FakeMediaBackend();
    const empty = await backend.generateImage({ prompt: "   ", outputDir: dir });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("invalid_input");

    const missing = await backend.editImage({
      inputPath: join(dir, "nope.png"),
      instruction: "make it dark",
      outputDir: dir,
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("not_found");
      expect(missing.error.message).toContain("nope.png");
    }

    const folder = tempDir();
    const notFile = await backend.transcribeAudio({ inputPath: folder });
    expect(notFile.ok).toBe(false);
    if (!notFile.ok) expect(notFile.error.code).toBe("invalid_input");
  });

  test("edits an existing image, describes an image, and transcribes audio", async () => {
    const dir = tempDir();
    const input = join(dir, "photo.png");
    writeFileSync(input, "not-a-real-png");
    const backend = new FakeMediaBackend();

    const edited = await backend.editImage({
      inputPath: input,
      instruction: "add snow",
      outputDir: dir,
    });
    expect(edited.ok).toBe(true);
    if (edited.ok) {
      expect(readFileSync(edited.value.path, "utf8")).toContain("FAKE EDIT");
    }

    const understood = await backend.understandImage({ inputPath: input, question: "What color?" });
    expect(understood.ok).toBe(true);
    if (understood.ok) {
      expect(understood.value.text).toContain("[fake description] photo.png");
      expect(understood.value.text).toContain("What color?");
      expect(understood.value.text).toContain("not a real vision model");
      expect(understood.value.backend).toBe("fake");
    }

    const audio = join(dir, "clip.wav");
    writeFileSync(audio, "RIFF");
    const transcribed = await backend.transcribeAudio({ inputPath: audio });
    expect(transcribed.ok).toBe(true);
    if (transcribed.ok) {
      expect(transcribed.value.text).toContain("[fake transcript] clip.wav");
    }
  });

  test("video is unsupported by default, and abilities can be turned off", async () => {
    const dir = tempDir();
    const backend = new FakeMediaBackend();
    const video = await backend.generateVideo({ prompt: "a river", outputDir: dir });
    expect(video.ok).toBe(false);
    if (!video.ok) {
      expect(video.error.code).toBe("unsupported");
      expect(video.error.message).toContain("Video generation");
    }

    const withVideo = new FakeMediaBackend({ capabilities: { videoGeneration: true } });
    const produced = await withVideo.generateVideo({ prompt: "a river", outputDir: dir });
    expect(produced.ok).toBe(true);

    const noImages = new FakeMediaBackend({ capabilities: { imageGeneration: false } });
    const denied = await noImages.generateImage({ prompt: "x", outputDir: dir });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe("unsupported");

    const down = new FakeMediaBackend({ healthy: false });
    const failed = await down.transcribeAudio({ inputPath: join(dir, "a.wav") });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe("backend_unavailable");

    const aborted = new AbortController();
    aborted.abort();
    const cancelled = await backend.generateImage({
      prompt: "x",
      outputDir: dir,
      signal: aborted.signal,
    });
    expect(cancelled.ok).toBe(false);
    if (!cancelled.ok) expect(cancelled.error.code).toBe("cancelled");
  });
});

describe("MediaQueue", () => {
  test("runs queued jobs in order, stores results, and writes audit records", async () => {
    const database = memoryDatabase();
    try {
      const store = new MediaJobStore(database);
      const audit = new InMemoryAuditLog();
      const dir = tempDir();
      const queue = new MediaQueue({ store, audit, outputDir: dir });
      const input = join(dir, "photo.png");
      writeFileSync(input, "x");

      const image = queue.enqueue({ kind: "image_generate", prompt: "a green tree" });
      queue.enqueue({
        kind: "image_understand",
        inputPath: input,
        prompt: "what is it?",
      });
      expect(queue.enqueue({ kind: "audio_transcribe", inputPath: input }).status).toBe("queued");
      expect(store.nextQueued()?.id).toBe(image.id);

      const summary = await queue.runAll(new FakeMediaBackend());
      expect(summary.processed).toBe(3);
      expect(summary.done).toBe(3);
      expect(summary.failed).toBe(0);
      const doneImage = summary.jobs[0];
      expect(doneImage?.status).toBe("done");
      expect(doneImage?.backend).toBe("fake");
      expect(doneImage?.resultPath?.startsWith(dir)).toBe(true);
      expect(doneImage?.resultPath ? existsSync(doneImage.resultPath) : false).toBe(true);
      expect(doneImage?.startedAt).toBeDefined();
      expect(doneImage?.finishedAt).toBeDefined();
      const doneUnderstand = summary.jobs[1];
      expect(doneUnderstand?.resultText).toContain("[fake description] photo.png");
      expect(summary.jobs[2]?.resultText).toContain("[fake transcript]");

      const entries = audit.entries();
      expect(entries).toHaveLength(3);
      expect(entries[0]).toMatchObject({
        tool: "media",
        action: "write",
        decision: "allow",
        code: "media_job",
        outcome: "ok",
      });
      expect(entries[0]?.target).toBe("a green tree");
      expect(entries[1]?.action).toBe("read");
      expect(entries[2]?.action).toBe("read");
    } finally {
      database.close();
    }
  });

  test("marks jobs failed with a clear error when the backend cannot do the action", async () => {
    const database = memoryDatabase();
    try {
      const store = new MediaJobStore(database);
      const audit = new InMemoryAuditLog();
      const queue = new MediaQueue({ store, audit, outputDir: tempDir() });
      const video = queue.enqueue({ kind: "video_generate", prompt: "a river" });
      const summary = await queue.runAll(new FakeMediaBackend());
      expect(summary.processed).toBe(1);
      expect(summary.failed).toBe(1);
      const failed = summary.jobs[0];
      expect(failed?.id).toBe(video.id);
      expect(failed?.status).toBe("failed");
      expect(failed?.errorCode).toBe("unsupported");
      expect(failed?.errorMessage).toContain("Video generation");
      expect(audit.entries()[0]?.outcome).toBe("error");
      expect(store.list({ status: "failed" }).map((job) => job.id)).toEqual([video.id]);
      expect(await queue.runAll(new FakeMediaBackend())).toMatchObject({ processed: 0 });
    } finally {
      database.close();
    }
  });

  test("cancels queued jobs and recovers jobs left running", async () => {
    const database = memoryDatabase();
    try {
      const store = new MediaJobStore(database);
      const queue = new MediaQueue({
        store,
        audit: new InMemoryAuditLog(),
        outputDir: tempDir(),
      });
      const job = queue.enqueue({ kind: "image_generate", prompt: "a house" });
      expect(queue.cancel("missing")).toBe(false);
      expect(queue.cancel(job.id)).toBe(true);
      expect(queue.cancel(job.id)).toBe(false);
      expect(store.get(job.id)?.status).toBe("cancelled");
      expect(await queue.runAll(new FakeMediaBackend())).toMatchObject({ processed: 0 });

      const crashed = queue.enqueue({ kind: "image_generate", prompt: "a car" });
      store.markRunning(crashed.id, "fake");
      expect(store.get(crashed.id)?.status).toBe("running");
      expect(queue.requeueRunning()).toBe(1);
      const recovered = store.get(crashed.id);
      expect(recovered?.status).toBe("queued");
      expect(recovered?.backend).toBeUndefined();
      expect(recovered?.startedAt).toBeUndefined();

      const done = queue.enqueue({ kind: "image_generate", prompt: "a boat" });
      await queue.runAll(new FakeMediaBackend());
      expect(store.get(done.id)?.status).toBe("done");
      expect(queue.cancel(done.id)).toBe(false);
    } finally {
      database.close();
    }
  });

  test("keeps jobs in the database across restarts and upgrades old databases", () => {
    const dir = tempDir();
    const path = join(dir, "kia.sqlite");
    const first = KiaDatabase.open({ path });
    expect(first.migrate().applied).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const created = new MediaJobStore(first).create({
      kind: "image_edit",
      prompt: "make it warmer",
      inputPath: "/tmp/photo.png",
    });
    first.close();

    const second = KiaDatabase.open({ path });
    expect(second.migrate().applied).toEqual([]);
    const loaded = new MediaJobStore(second).get(created.id);
    expect(loaded).toEqual(created);
    expect(loaded?.inputPath).toBe("/tmp/photo.png");
    second.close();
  });
});
