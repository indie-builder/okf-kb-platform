import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { acp, claudeCode, codex } from "@e2e-dev/acp";
import { web } from "@e2e-dev/web";
import { defineConfig, type StepExecutor } from "e2e";

const CLAUDE_PROVIDER_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
] as const;

function loadClaudeSettingsEnv(): Record<string, string> {
  const configDir =
    process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".claude");
  const settingsPath = path.join(configDir, "settings.json");
  if (!existsSync(settingsPath)) return {};
  const parsed: unknown = JSON.parse(readFileSync(settingsPath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || !("env" in parsed))
    return {};
  const rawEnv = (parsed as { env?: unknown }).env;
  if (typeof rawEnv !== "object" || rawEnv === null) return {};
  const entries = rawEnv as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of CLAUDE_PROVIDER_ENV_KEYS) {
    if (process.env[key]?.trim()) continue;
    const value = entries[key];
    if (typeof value === "string" && value.trim()) out[key] = value;
  }
  return out;
}

const ACP_EXECUTORS: Record<
  string,
  (model?: string, thoughtLevel?: string) => StepExecutor
> = {
  antigravity: (model, thoughtLevel) =>
    acp({
      command: "bun",
      args: [
        "run",
        path.resolve(import.meta.dirname, "scripts/agy-acp-bridge.ts"),
        "--thought-level",
        thoughtLevel || "high",
        "acp",
        "--include-default-customizations=false",
      ],
      name: "antigravity",
      model: model || "gemini-helium",
    }),
  "claude-code": (model) => {
    const env = loadClaudeSettingsEnv();
    return claudeCode({
      model: model || "opus",
      ...(Object.keys(env).length > 0 ? { env } : {}),
    });
  },
  codex: (model) => codex(model ? { model } : undefined),
  devin: (model) =>
    acp({
      command: "devin",
      args: ["acp"],
      name: "devin",
      ...(model ? { model } : {}),
    }),
};

const acpAgent = process.env.E2E_ACP_AGENT?.trim() || "antigravity";
const acpModel = process.env.E2E_ACP_MODEL?.trim() || undefined;
const acpThoughtLevel = process.env.E2E_ACP_THOUGHT_LEVEL?.trim() || undefined;
if (!Object.hasOwn(ACP_EXECUTORS, acpAgent)) {
  throw new Error(
    `Unsupported E2E_ACP_AGENT "${acpAgent}". Expected one of: ${Object.keys(ACP_EXECUTORS).join(", ")}.`,
  );
}
const executor = ACP_EXECUTORS[acpAgent]!(acpModel, acpThoughtLevel);

const appUrl = process.env.APP_URL?.trim();

const config = defineConfig({
  tests: "tests/e2e/**/*.e2e.ts",
  workers: process.env.CI ? 2 : 4,
  agents: { default: { executor } },
  targets: [
    { name: "system", platform: "system" },
    appUrl
      ? { name: "web", engine: web(), app: { url: appUrl } }
      : {
          name: "web",
          engine: web(),
          app: {
            url: "http://127.0.0.1:0",
            readyUrl: "http://127.0.0.1:{port}/",
            command: {
              executable: "bun",
              args: ["run", "tests/e2e/web/start-stack.ts", "{port}"],
              inheritEnv: ["TEST_DATABASE_URL"],
              startupTimeout: 60_000,
              shutdownTimeout: 15_000,
              log: ".e2e/logs/web.log",
            },
          },
        },
  ],
});

export default config;
