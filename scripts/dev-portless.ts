import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const BYPASS = process.env.PORTLESS === "0" || process.env.PORTLESS === "skip";
const UV_ARGS =
  "uv run --no-project --with fastapi --with uvicorn --with python-multipart --with beautifulsoup4 --with python-docx --with openpyxl --with python-pptx --with pypdf uvicorn app.main:app".split(
    " ",
  );

const runPortless = (...args: string[]) =>
  Bun.spawnSync(["portless", ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });

function portlessUrl(name: string, fallback: string): string {
  if (BYPASS) return fallback;
  const r = runPortless("get", name);
  if (r.exitCode !== 0)
    throw new Error(
      `portless get ${name} failed (exit ${r.exitCode}): ${r.stderr.toString("utf8").trim()}`,
    );
  const url = r.stdout.toString("utf8").trim();
  if (!url) throw new Error(`portless get ${name} returned an empty URL.`);
  return url;
}

function siblingEnv(): Record<string, string> {
  if (BYPASS) return {};
  const r = runPortless("env", "--json");
  if (r.exitCode !== 0) return {};
  try {
    const p = JSON.parse(r.stdout.toString("utf8")) as unknown;
    if (typeof p !== "object" || p === null || Array.isArray(p)) return {};
    return Object.fromEntries(
      Object.entries(p).filter(
        (e): e is [string, string] => typeof e[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

if (!BYPASS && Bun.which("portless") === null) {
  throw new Error(
    "portless CLI not found in PATH. Install portless or re-run with PORTLESS=0.",
  );
}

const webUrl = portlessUrl("okf-kb", "http://127.0.0.1:5173");
const apiUrl = portlessUrl("api.okf-kb", "http://127.0.0.1:3100");
const docreaderUrl = portlessUrl("docreader.okf-kb", "http://127.0.0.1:8090");
const baseEnv: Record<string, string> = {
  ...(process.env as Record<string, string>),
  ...siblingEnv(),
};
const hasUv = Bun.which("uv") !== null;
const children: Array<{ name: string; proc: ReturnType<typeof Bun.spawn> }> =
  [];
const spawn = (
  name: string,
  cmd: string[],
  env: Record<string, string>,
  cwd = ROOT,
) =>
  children.push({
    name,
    proc: Bun.spawn(cmd, { cwd, stdout: "inherit", stderr: "inherit", env }),
  });
const wrap = (name: string, cmd: string[]) =>
  BYPASS ? cmd : ["portless", name, ...cmd];

if (hasUv) {
  spawn(
    "docreader.okf-kb",
    BYPASS
      ? [...UV_ARGS, "--host", "127.0.0.1", "--port", "8090", "--reload"]
      : [
          "portless",
          "docreader.okf-kb",
          "sh",
          "-c",
          `exec ${UV_ARGS.join(" ")} --host "\${HOST:-127.0.0.1}" --port "\${PORT:-8090}" --reload`,
        ],
    baseEnv,
    path.join(ROOT, "services/docreader"),
  );
} else {
  console.warn(
    "[dev:portless] uv not found in PATH; skipping docreader.okf-kb (server inline parser fallback stays active).",
  );
}

spawn(
  "api.okf-kb",
  wrap("api.okf-kb", ["bun", "--cwd", "apps/server", "run", "dev"]),
  {
    ...baseEnv,
    ...(!BYPASS && {
      TRUST_PROXY: baseEnv.TRUST_PROXY ?? "true",
      CORS_ORIGINS: baseEnv.CORS_ORIGINS ?? `${webUrl},${apiUrl}`,
    }),
    ...(hasUv && { DOCREADER_URL: docreaderUrl }),
  },
);
spawn("okf-kb", wrap("okf-kb", ["bun", "--cwd", "apps/web", "run", "dev"]), {
  ...baseEnv,
  OKF_API_URL: apiUrl,
});

console.log(
  `\nOKF-KB dev stack starting (${BYPASS ? "direct localhost mode, PORTLESS=0" : "Portless .localhost mode"}):\n  Web UI:     ${webUrl}\n  API & MCP:  ${apiUrl}  (OpenAPI: ${apiUrl}/docs)\n  Docreader:  ${hasUv ? docreaderUrl : "(skipped: uv not installed)"}\n  CLI login:  okfkb login --server ${apiUrl} --api-key okf_dev_local_key\n`,
);

let stopping = false;
const shutdown = async (signal: NodeJS.Signals, code: number) => {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.proc.exitCode === null) c.proc.kill(signal);
  await Promise.allSettled(children.map((c) => c.proc.exited));
  process.exit(code);
};
process.on("SIGINT", () => void shutdown("SIGINT", 0));
process.on("SIGTERM", () => void shutdown("SIGTERM", 0));

const first = await Promise.race(
  children.map(async (c) => ({ name: c.name, code: await c.proc.exited })),
);
if (!stopping) {
  console.error(
    `[dev:portless] ${first.name} exited with code ${first.code}; shutting down remaining services.`,
  );
  await shutdown("SIGTERM", first.code === 0 ? 0 : 1);
}
