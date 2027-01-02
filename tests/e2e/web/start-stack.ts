import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTestDatabase } from "../../../scripts/test-postgres.js";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const webPort = Number(process.argv[2]);
if (!Number.isInteger(webPort) || webPort <= 0) {
  throw new Error(
    `Expected a positive web port argument, got "${process.argv[2] ?? ""}".`,
  );
}

let db: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let dbPending:
  Promise<Awaited<ReturnType<typeof createTestDatabase>>> | undefined;
let dataDir: string | undefined;
let apiProc: ReturnType<typeof Bun.spawn> | undefined;
let webProc: ReturnType<typeof Bun.spawn> | undefined;
let shuttingDown = false;
let shutdownPromise: Promise<never> | undefined;

async function stopChild(proc: ReturnType<typeof Bun.spawn> | undefined) {
  if (!proc || proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  const exited = await Promise.race([
    proc.exited.then(() => true),
    Bun.sleep(5_000).then(() => false),
  ]);
  if (!exited && proc.exitCode === null) {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

function shutdown(exitCode: number): Promise<never> {
  shuttingDown = true;
  shutdownPromise ??= (async () => {
    await Promise.all([stopChild(webProc), stopChild(apiProc)]);
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    if (!db && dbPending) {
      db = await dbPending.catch(() => undefined);
    }
    if (db) await db.drop();
    process.exit(exitCode);
  })();
  return shutdownPromise;
}

process.on("SIGTERM", () => {
  void shutdown(0);
});
process.on("SIGINT", () => {
  void shutdown(0);
});

async function main() {
  dbPending = createTestDatabase();
  db = await dbPending;
  if (shuttingDown) return;

  dataDir = mkdtempSync(path.join(os.tmpdir(), "okfkb-web-e2e-"));

  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  const apiPort = probe.port;
  probe.stop(true);
  if (typeof apiPort !== "number") {
    throw new Error("Failed to reserve an ephemeral API port.");
  }

  const baseEnv: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "TMP", "TEMP"]) {
    const value = process.env[key];
    if (value !== undefined) baseEnv[key] = value;
  }

  const logPath = path.resolve(REPO_ROOT, ".e2e/logs/api.log");
  mkdirSync(path.dirname(logPath), { recursive: true });
  const logFd = openSync(logPath, "a");

  try {
    apiProc = Bun.spawn(
      ["bun", "--cwd", "apps/server", "run", "src/index.ts"],
      {
        cwd: REPO_ROOT,
        stdin: "ignore",
        stdout: logFd,
        stderr: logFd,
        env: {
          ...baseEnv,
          PORT: String(apiPort),
          HOST: "127.0.0.1",
          NODE_ENV: "development",
          AUTH_REQUIRED: "false",
          BOOTSTRAP_ADMIN_EMAIL: "e2e-admin@okf-kb.local",
          BOOTSTRAP_ADMIN_PASSWORD: crypto.randomUUID(),
          SERVER_ROLE: "all",
          DATABASE_URL: db.url,
          DATA_DIR: dataDir,
          ALLOW_LOCAL_GIT_PATHS: "true",
          DB_POOL_MAX: "4",
          RATE_LIMIT_RPM: "10000",
          LOG_LEVEL: "warn",
          ANTHROPIC_API_KEY: "",
          DOCREADER_URL: "",
          REDIS_URL: "",
        },
      },
    );
  } finally {
    closeSync(logFd);
  }

  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const readyUrl = `${apiUrl}/health/ready`;
  let lastError: unknown;
  let ready = false;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (shuttingDown) return;
    if (apiProc.exitCode !== null) {
      throw new Error(
        `API server exited early with code ${apiProc.exitCode}. See .e2e/logs/api.log.`,
      );
    }
    try {
      const response = await fetch(readyUrl);
      if (response.ok) {
        ready = true;
        break;
      }
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await Bun.sleep(150);
  }
  if (!ready) {
    throw new Error(
      `Timed out waiting for ${readyUrl}: ${String(lastError)}. See .e2e/logs/api.log.`,
    );
  }
  if (shuttingDown) return;

  webProc = Bun.spawn(
    [
      "bun",
      "--cwd",
      "apps/web",
      "run",
      "dev",
      "--",
      "--host",
      "127.0.0.1",
      "--port",
      String(webPort),
      "--strictPort",
      "--bypass-lock",
    ],
    {
      cwd: REPO_ROOT,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...baseEnv,
        PORT: String(webPort),
        HOST: "127.0.0.1",
        OKF_API_URL: apiUrl,
      },
    },
  );

  const exited = await Promise.race([
    apiProc.exited.then((code) => ({ name: "api", code })),
    webProc.exited.then((code) => ({ name: "web", code })),
  ]);
  if (!shuttingDown) {
    console.error(
      `Web E2E stack child "${exited.name}" exited with code ${exited.code}.`,
    );
    await shutdown(1);
  }
}

main().catch(async (error) => {
  console.error(error);
  await shutdown(1);
});
