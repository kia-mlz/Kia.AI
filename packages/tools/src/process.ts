import { homedir } from "node:os";

export interface ProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  truncated: boolean;
}

export interface RunProcessOptions {
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  maxOutputChars: number;
  /** Extra environment variables merged into the minimal child environment. */
  env?: Record<string, string>;
}

/** Minimal environment for child processes. Never passes the full parent env. */
export function safeChildEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME ?? homedir(),
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    PAGER: "cat",
  };
  return { ...env, ...extra };
}

/**
 * Run a process without a shell. Output is capped; the process is killed when
 * the timeout or the abort signal fires. The caller supplies the argument
 * list, so no string is ever interpreted by a shell here.
 */
export async function runProcess(
  argv: readonly string[],
  options: RunProcessOptions,
): Promise<ProcessResult> {
  const first = argv[0];
  if (!first) {
    return {
      exitCode: null,
      stdout: "",
      stderr: "No command given.",
      timedOut: false,
      cancelled: false,
      truncated: false,
    };
  }
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([...argv], {
      cwd: options.cwd,
      env: safeChildEnv(options.env),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (cause) {
    return {
      exitCode: null,
      stdout: "",
      stderr: cause instanceof Error ? cause.message : String(cause),
      timedOut: false,
      cancelled: false,
      truncated: false,
    };
  }

  let timedOut = false;
  let cancelled = false;
  let truncated = false;
  const kill = (): void => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // Process already gone.
    }
  };
  const timer = setTimeout(
    () => {
      timedOut = true;
      kill();
    },
    Math.max(1, options.timeoutMs),
  );
  const onAbort = (): void => {
    cancelled = true;
    kill();
  };
  if (options.signal.aborted) onAbort();
  else options.signal.addEventListener("abort", onAbort, { once: true });

  const stdoutReader = startCapped(
    proc.stdout as ReadableStream<Uint8Array>,
    options.maxOutputChars,
    () => {
      truncated = true;
    },
  );
  const stderrReader = startCapped(
    proc.stderr as ReadableStream<Uint8Array>,
    options.maxOutputChars,
    () => {
      truncated = true;
    },
  );
  const exitCode = await proc.exited.catch(() => null);
  clearTimeout(timer);
  options.signal.removeEventListener("abort", onAbort);
  const [stdout, stderr] = await Promise.all([drain(stdoutReader), drain(stderrReader)]);
  return { exitCode, stdout, stderr, timedOut, cancelled, truncated };
}

interface CappedReader {
  result: Promise<string>;
  cancel: () => Promise<void>;
}

/** Wait a short time for the stream to close after the process exits, then cancel it. */
async function drain(reader: CappedReader): Promise<string> {
  let finished = false;
  void reader.result.then(() => {
    finished = true;
  });
  await Promise.race([reader.result, Bun.sleep(200)]);
  if (!finished) {
    await reader.cancel().catch(() => {});
  }
  return reader.result;
}

function startCapped(
  stream: ReadableStream<Uint8Array>,
  maxChars: number,
  onOverflow: () => void,
): CappedReader {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const result = (async () => {
    let text = "";
    let overflowed = false;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (overflowed) continue;
        text += decoder.decode(value, { stream: true });
        if (text.length > maxChars) {
          overflowed = true;
          text = text.slice(0, maxChars);
          onOverflow();
        }
      }
    } catch {
      // Stream closed by a kill. Keep what was read.
    } finally {
      reader.releaseLock();
    }
    return text;
  })();
  return {
    result,
    cancel: async () => {
      await reader.cancel();
    },
  };
}
