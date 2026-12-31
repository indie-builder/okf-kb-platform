export type SubprocessErrorCode =
  "timeout" | "max_buffer" | "exit" | "spawn" | "io";

export interface RunGitOptions {
  cwd?: string;
  timeoutMs?: number;
  maxBuffer?: number;
  env?: Record<string, string | undefined>;
  inheritFd?: number;
}

export interface RunGitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export class SubprocessError extends Error {
  readonly code: SubprocessErrorCode;
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly signalCode: NodeJS.Signals | number | null;
  readonly exitConfirmed?: boolean;
  readonly exited?: Promise<void>;

  constructor(
    code: SubprocessErrorCode,
    message: string,
    opts?: {
      exitCode?: number | null;
      stderr?: string;
      signalCode?: NodeJS.Signals | number | null;
      exitConfirmed?: boolean;
      exited?: Promise<void>;
      cause?: unknown;
    },
  ) {
    super(
      message,
      opts?.cause !== undefined ? { cause: opts.cause } : undefined,
    );
    this.name = "SubprocessError";
    this.code = code;
    this.exitCode = opts?.exitCode ?? null;
    this.stderr = opts?.stderr ?? "";
    this.signalCode = opts?.signalCode ?? null;
    if (opts?.exitConfirmed !== undefined) {
      this.exitConfirmed = opts.exitConfirmed;
    }
    if (opts?.exited !== undefined) {
      this.exited = opts.exited;
    }
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BUFFER = 1024 * 1024;
const KILL_GRACE_MS = 250;
const EXIT_SETTLE_MS = 500;

type AbortReason =
  { code: "timeout" } | { code: "max_buffer"; stream: "stdout" | "stderr" };

type ExitWaitResult =
  | { exitConfirmed: true; exitCode: number }
  | { exitConfirmed: false; exitCode: null };

export async function runGit(
  args: readonly string[],
  opts: RunGitOptions = {},
): Promise<RunGitResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBuffer = opts.maxBuffer ?? DEFAULT_MAX_BUFFER;

  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", ...opts.env };
  let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    proc =
      opts.inheritFd !== undefined
        ? Bun.spawn(["git", ...args], {
            cwd: opts.cwd,
            stdio: ["ignore", "pipe", "pipe", opts.inheritFd],
            env,
          })
        : Bun.spawn(["git", ...args], {
            cwd: opts.cwd,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            env,
          });
  } catch (cause) {
    throw new SubprocessError(
      "spawn",
      `Failed to spawn git: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }

  const stdoutReader = proc.stdout.getReader();
  const stderrReader = proc.stderr.getReader();
  const state: { failure: AbortReason | null; exited: boolean } = {
    failure: null,
    exited: false,
  };
  let readersCancelled = false;
  let settled = false;
  let finished = false;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelReaders = () => {
    if (readersCancelled) return;
    readersCancelled = true;
    void stdoutReader.cancel().catch(() => {});
    void stderrReader.cancel().catch(() => {});
  };

  const clearKillTimers = () => {
    if (killTimer !== undefined) {
      clearTimeout(killTimer);
      killTimer = undefined;
    }
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer);
      settleTimer = undefined;
    }
  };

  let resolveExit!: (result: ExitWaitResult) => void;
  let rejectExit!: (err: unknown) => void;
  const exitWaitPromise = new Promise<ExitWaitResult>((resolve, reject) => {
    resolveExit = resolve;
    rejectExit = reject;
  });

  let resolveConfirmedExit!: () => void;
  const confirmedExitPromise = new Promise<void>((resolve) => {
    resolveConfirmedExit = resolve;
  });

  const armSettleTimer = () => {
    if (state.exited || settleTimer !== undefined) return;
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      if (!state.exited) {
        resolveExit({ exitConfirmed: false, exitCode: null });
      }
    }, EXIT_SETTLE_MS);
  };

  void proc.exited.then(
    (code) => {
      state.exited = true;
      clearKillTimers();
      resolveConfirmedExit();
      resolveExit({ exitConfirmed: true, exitCode: code });
    },
    (err) => {
      clearKillTimers();
      if (state.failure || finished) {
        resolveExit({ exitConfirmed: false, exitCode: null });
      } else {
        rejectExit(err);
      }
    },
  );

  const triggerMaxBuffer = (stream: "stdout" | "stderr") => {
    if (state.failure || finished) return;
    state.failure = { code: "max_buffer", stream };
    if (timeoutTimer !== undefined) {
      clearTimeout(timeoutTimer);
      timeoutTimer = undefined;
    }
    cancelReaders();
    if (!state.exited) {
      proc.kill("SIGKILL");
      armSettleTimer();
    }
  };

  const readStream = async (
    reader: typeof stdoutReader,
    stream: "stdout" | "stderr",
  ) => {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let text = "";
    let bytes = 0;
    while (true) {
      const chunk = await reader.read().catch((err) => {
        if (state.failure || finished)
          return { done: true as const, value: undefined };
        throw err;
      });
      if (chunk.done || !chunk.value || state.failure || finished) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBuffer) {
        triggerMaxBuffer(stream);
        break;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  };

  if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
    timeoutTimer = setTimeout(() => {
      timeoutTimer = undefined;
      if (state.failure || finished) return;
      state.failure = { code: "timeout" };
      cancelReaders();
      if (!state.exited) {
        proc.kill("SIGTERM");
        killTimer = setTimeout(() => {
          killTimer = undefined;
          if (!state.exited) {
            proc.kill("SIGKILL");
            armSettleTimer();
          }
        }, KILL_GRACE_MS);
      }
    }, timeoutMs);
  }

  try {
    const [exitWait, stdout, stderr] = await Promise.all([
      exitWaitPromise,
      readStream(stdoutReader, "stdout"),
      readStream(stderrReader, "stderr"),
    ]);
    settled = true;

    if (state.failure) {
      const suffix = exitWait.exitConfirmed ? "" : " (exit unconfirmed)";
      const exitCode = exitWait.exitConfirmed ? proc.exitCode : null;
      const signalCode = exitWait.exitConfirmed ? proc.signalCode : null;
      if (state.failure.code === "timeout") {
        throw new SubprocessError(
          "timeout",
          `git timed out after ${timeoutMs}ms${suffix}`,
          {
            exitCode,
            stderr,
            signalCode,
            exitConfirmed: exitWait.exitConfirmed,
            exited: confirmedExitPromise,
          },
        );
      }
      throw new SubprocessError(
        "max_buffer",
        `git ${state.failure.stream} exceeded maxBuffer of ${maxBuffer} bytes${suffix}`,
        {
          exitCode,
          stderr,
          signalCode,
          exitConfirmed: exitWait.exitConfirmed,
          exited: confirmedExitPromise,
        },
      );
    }

    if (exitWait.exitCode !== 0 || proc.signalCode !== null) {
      const snippet = stderr.trim().slice(0, 500);
      const base =
        proc.signalCode !== null
          ? `git terminated by signal ${proc.signalCode}`
          : `git exited with code ${exitWait.exitCode}`;
      throw new SubprocessError(
        "exit",
        snippet ? `${base}: ${snippet}` : base,
        {
          exitCode:
            proc.signalCode !== null ? proc.exitCode : exitWait.exitCode,
          stderr,
          signalCode: proc.signalCode,
          exitConfirmed: exitWait.exitConfirmed,
          exited: confirmedExitPromise,
        },
      );
    }

    return { stdout, stderr, exitCode: exitWait.exitCode };
  } catch (err) {
    if (err instanceof SubprocessError) throw err;
    finished = true;
    if (timeoutTimer !== undefined) {
      clearTimeout(timeoutTimer);
      timeoutTimer = undefined;
    }
    cancelReaders();
    if (!state.exited) {
      proc.kill("SIGKILL");
      armSettleTimer();
      await exitWaitPromise.catch(() => undefined);
    }
    settled = true;
    const suffix = state.exited ? "" : " (exit unconfirmed)";
    const detail = err instanceof Error ? err.message : String(err);
    throw new SubprocessError(
      "io",
      `git subprocess I/O failed: ${detail}${suffix}`,
      {
        exitCode: state.exited ? proc.exitCode : null,
        signalCode: state.exited ? proc.signalCode : null,
        exitConfirmed: state.exited,
        exited: confirmedExitPromise,
        cause: err,
      },
    );
  } finally {
    finished = true;
    if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
    clearKillTimers();
    if (!settled) {
      cancelReaders();
      if (!state.exited) proc.kill("SIGKILL");
    }
  }
}
