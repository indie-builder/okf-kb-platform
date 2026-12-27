import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const BYPASS_PORTLESS =
  process.env.PORTLESS === "0" || process.env.PORTLESS === "skip";

const UV_DOCREADER_ARGS = [
  "uv",
  "run",
  "--no-project",
  "--with",
  "fastapi",
  "--with",
  "uvicorn",
  "--with",
  "python-multipart",
  "--with",
  "beautifulsoup4",
  "--with",
  "python-docx",
  "--with",
  "openpyxl",
  "--with",
  "python-pptx",
  "--with",
  "pypdf",
  "uvicorn",
  "app.main:app",
];

function resolvePortlessUrl(name: string, fallbackUrl: string): string {
  if (BYPASS_PORTLESS) return fallbackUrl;
  const result = Bun.spawnSync(["portless", "get", name], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString("utf8").trim();
    throw new Error(
      `portless get ${name} failed (exit ${result.exitCode}): ${stderr}`,
    );
  }
  const url = result.stdout.toString("utf8").trim();
  if (!url) {
    throw new Error(`portless get ${name} returned an empty URL.`);
  }
  return url;
}

function loadPortlessSiblingEnv(): Record<string, string> {
  if (BYPASS_PORTLESS) return {};
  const result = Bun.spawnSync(["portless", "env", "--json"], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) return {};
  try {
    const parsed = JSON.parse(result.stdout.toString("utf8")) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") env[key] = value;
    }
    return env;
  } catch {
    return {};
  }
}

function hasCommand(command: string): boolean {
  return Bun.which(command) !== null;
}

async function main(): Promise<void> {
  if (!BYPASS_PORTLESS && !hasCommand("portless")) {
    throw new Error(
      "portless CLI not found in PATH. Install portless or re-run with PORTLESS=0.",
    );
  }

  const webUrl = resolvePortlessUrl("okf-kb", "http://127.0.0.1:5173");
  const apiUrl = resolvePortlessUrl("api.okf-kb", "http://127.0.0.1:3100");
  const docreaderUrl = resolvePortlessUrl(
    "docreader.okf-kb",
    "http://127.0.0.1:8090",
  );
  const siblingEnv = loadPortlessSiblingEnv();
  const baseEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...siblingEnv,
  };

  const hasUv = hasCommand("uv");
  const children: Array<{ name: string; proc: ReturnType<typeof Bun.spawn> }> =
    [];

  if (hasUv) {
    const docreaderCmd = BYPASS_PORTLESS
      ? [
          ...UV_DOCREADER_ARGS,
          "--host",
          "127.0.0.1",
          "--port",
          "8090",
          "--reload",
        ]
      : [
          "portless",
          "docreader.okf-kb",
          "sh",
          "-c",
          `exec ${UV_DOCREADER_ARGS.join(" ")} --host "\${HOST:-127.0.0.1}" --port "\${PORT:-8090}" --reload`,
        ];
    children.push({
      name: "docreader.okf-kb",
      proc: Bun.spawn(docreaderCmd, {
        cwd: path.join(REPO_ROOT, "services/docreader"),
        stdout: "inherit",
        stderr: "inherit",
        env: baseEnv,
      }),
    });
  } else {
    console.warn(
      "[dev:portless] uv not found in PATH; skipping docreader.okf-kb (server inline parser fallback stays active).",
    );
  }

  const serverCmd = BYPASS_PORTLESS
    ? ["bun", "--cwd", "apps/server", "run", "dev"]
    : ["portless", "api.okf-kb", "bun", "--cwd", "apps/server", "run", "dev"];
  children.push({
    name: "api.okf-kb",
    proc: Bun.spawn(serverCmd, {
      cwd: REPO_ROOT,
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...baseEnv,
        ...(!BYPASS_PORTLESS
          ? {
              TRUST_PROXY: baseEnv.TRUST_PROXY ?? "true",
              CORS_ORIGINS: baseEnv.CORS_ORIGINS ?? `${webUrl},${apiUrl}`,
            }
          : {}),
        ...(hasUv ? { DOCREADER_URL: docreaderUrl } : {}),
      },
    }),
  });

  const webCmd = BYPASS_PORTLESS
    ? ["bun", "--cwd", "apps/web", "run", "dev"]
    : ["portless", "okf-kb", "bun", "--cwd", "apps/web", "run", "dev"];
  children.push({
    name: "okf-kb",
    proc: Bun.spawn(webCmd, {
      cwd: REPO_ROOT,
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...baseEnv,
        OKF_API_URL: apiUrl,
      },
    }),
  });

  console.log("");
  console.log(
    `OKF-KB dev stack starting (${BYPASS_PORTLESS ? "direct localhost mode, PORTLESS=0" : "Portless .localhost mode"}):`,
  );
  console.log(`  Web UI:     ${webUrl}`);
  console.log(`  API & MCP:  ${apiUrl}  (OpenAPI: ${apiUrl}/docs)`);
  console.log(
    `  Docreader:  ${hasUv ? docreaderUrl : "(skipped: uv not installed)"}`,
  );
  console.log(
    `  CLI login:  okfkb login --server ${apiUrl} --api-key okf_dev_local_key`,
  );
  console.log("");

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals, exitCode: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of children) {
      if (child.proc.exitCode === null) {
        child.proc.kill(signal);
      }
    }
    await Promise.allSettled(children.map((child) => child.proc.exited));
    process.exit(exitCode);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT", 0);
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM", 0);
  });

  const first = await Promise.race(
    children.map(async (child) => ({
      name: child.name,
      code: await child.proc.exited,
    })),
  );
  if (!shuttingDown) {
    console.error(
      `[dev:portless] ${first.name} exited with code ${first.code}; shutting down remaining services.`,
    );
    await shutdown("SIGTERM", first.code === 0 ? 0 : 1);
  }
}

await main();
