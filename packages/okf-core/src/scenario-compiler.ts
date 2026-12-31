import type {
  OkfPageSummary,
  ScenarioBranch,
  ScenarioCallChain,
  ScenarioCandidate,
  ScenarioChain,
  ScenarioClaimBinding,
  ScenarioCompensation,
  ScenarioCompilation,
  ScenarioCompile,
  ScenarioEscalationCandidate,
  ScenarioMqConsumer,
  ScenarioRegistration,
  ScenarioRepoBaseline,
  ScenarioReverseCaller,
  ScenarioRuntimeControl,
  ScenarioStepInput,
} from "@okf-kb/shared";
import { publicationState, scenarioTermScore } from "@okf-kb/shared";
import {
  formatUntrustedSnippet,
  tokenizeOkfBm25,
  type WikiGraph,
} from "./markdown.js";
import {
  isBusinessDomain,
  sourceKey,
  type SourceSnapshot,
} from "./scenarios.js";

type Material = { resource: string; text: string; snapshot?: SourceSnapshot };

export type ScenarioRepoFile = {
  sourceId: string;
  repository: string;
  path: string;
  text: string;
  commitSha?: string;
  branch?: string;
};

type ExtractedFileSignals = {
  resource: string;
  file?: ScenarioRepoFile;
  stem: string;
  ids: Set<string>;
  definedSymbols: string[];
  callChains: ScenarioCallChain[];
  mqConsumers: ScenarioMqConsumer[];
  registrations: ScenarioRegistration[];
  compensations: ScenarioCompensation[];
  detectedControls: ScenarioRuntimeControl[];
};

const normalize = (s: string) =>
  s.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");

const identifiers = (text: string) => {
  const plain = text.replace(
    /!?\[[^\]]*\]\([^)]+\)|(?:https?|doc|repo|gitlab|github|feishu|lark):\/\/\S+/gu,
    " ",
  );
  const hits =
    plain.match(
      /(?:\/[\w{}:.-]+){2,}|\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\b/gu,
    ) ?? [];
  return new Set(
    hits.filter(
      (id) =>
        id.length <= 200 &&
        (/[a-z\d][A-Z]|[A-Za-z]_[A-Za-z]|^\//u.test(id) ||
          /^[A-Z][a-z]+[A-Z]/u.test(id)),
    ),
  );
};

function dependencyKind(text: string): ScenarioCandidate["kind"] {
  if (/兜底|补偿|异常|拒绝|回滚|fallback/iu.test(text)) return "exception";
  if (/开关|配置|实验组|灰度|process\.env|feature.?flag/iu.test(text))
    return "config";
  if (/消息|事件|消费端|subscribe\b|publish\b|event\b/iu.test(text))
    return "event";
  if (/数据库|数据表|\b(?:select|insert into|update \w+ set)\b/iu.test(text))
    return "data";
  if (/接口|\b(?:GET|POST|PUT|DELETE|PATCH)\s+\/|api\//iu.test(text))
    return "api";
  if (/实现|函数|\b(?:function|class|def|func)\s+\w+/iu.test(text))
    return "implementation";
  return "rule";
}

const IGNORED_CALLEES = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "throw",
  "new",
  "typeof",
  "await",
  "async",
  "function",
  "class",
  "super",
  "this",
  "self",
  "def",
  "func",
  "import",
  "from",
  "require",
  "export",
  "default",
  "const",
  "let",
  "var",
  "print",
  "println",
  "printf",
  "len",
  "str",
  "int",
  "float",
  "bool",
  "dict",
  "list",
  "tuple",
  "set",
  "map",
  "filter",
  "reduce",
  "forEach",
  "flatMap",
  "some",
  "every",
  "find",
  "push",
  "pop",
  "shift",
  "slice",
  "splice",
  "split",
  "join",
  "trim",
  "replace",
  "match",
  "test",
  "exec",
  "includes",
  "startsWith",
  "endsWith",
  "toLowerCase",
  "toUpperCase",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "get",
  "has",
  "add",
  "delete",
  "clear",
  "keys",
  "values",
  "entries",
  "assign",
  "freeze",
  "stringify",
  "parse",
  "resolve",
  "reject",
  "then",
  "finally",
  "log",
  "info",
  "warn",
  "error",
  "debug",
  "trace",
  "format",
  "append",
  "extend",
  "Error",
  "TypeError",
  "Promise",
  "Array",
  "Object",
  "String",
  "Number",
  "Boolean",
  "Date",
  "Math",
  "JSON",
  "RegExp",
  "Set",
  "Map",
]);

const IGNORED_OBJECTS = new Set([
  "console",
  "logger",
  "log",
  "Math",
  "JSON",
  "Object",
  "Array",
  "Promise",
  "Number",
  "String",
  "Date",
  "RegExp",
  "Reflect",
  "Symbol",
  "fmt",
  "strings",
  "strconv",
  "time",
  "os",
  "sys",
  "re",
  "json",
  "logging",
  "System",
  "Arrays",
  "Collections",
  "Objects",
  "Optional",
  "Stream",
  "process",
  "Bun",
  "Buffer",
]);

const IGNORED_CONFIG_FILES =
  /(?:^|\/)(?:package(?:-lock)?\.json|tsconfig(?:\.[^/]+)?\.json|jsconfig\.json|biome\.json|bun\.lock|yarn\.lock|pnpm-lock\.yaml|composer\.json|cargo\.toml)$/iu;

const CONFIG_FILE_EXT = /\.(?:json|ya?ml|toml|env)$/iu;
const ENV_FILE_RE = /(?:^|\/)\.env(?:\.[A-Za-z0-9_-]+)?$/iu;

const CONTROL_KEY_RE =
  /(?:flag|gray|grey|canary|enable|switch|allowlist|whitelist|compat|legacy|rollout|toggle|feature|percent|ratio|store|tenant|region|mode|retry|timeout|limit|threshold|fallback|downgrade|killswitch|circuit)/iu;

const IGNORED_CONFIG_KEYS = new Set([
  "name",
  "version",
  "description",
  "type",
  "main",
  "types",
  "exports",
  "scripts",
  "dependencies",
  "devdependencies",
  "peerdependencies",
  "private",
  "license",
  "author",
  "environment",
  "environments",
  "env",
  "enabled",
  "value",
  "default",
  "defaultvalue",
  "condition",
  "features",
  "flags",
  "controls",
  "config",
  "settings",
  "rules",
  "items",
  "metadata",
  "id",
  "key",
  "kind",
  "title",
  "path",
  "owner",
  "domain",
]);

const slugId = (raw: string, fallback: string) => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  return cleaned || fallback;
};

const fileStem = (filePath: string) => {
  const base = filePath.split("/").pop() ?? filePath;
  return base.replace(/\.[^.]+$/u, "") || base;
};

const repoFileResource = (file: ScenarioRepoFile) => {
  const repo = file.repository.trim().replace(/\/+$/u, "");
  const rel = file.path.replace(/^\/+/u, "");
  if (!repo) return `repo://${rel}`;
  return file.commitSha ? `${repo}@${file.commitSha}/${rel}` : `${repo}/${rel}`;
};

const withLine = (resource: string, line?: number) =>
  line && line > 0 && !resource.includes("#")
    ? `${resource}#L${line}`
    : resource;

function classifyControlKind(
  key: string,
  context: string,
  defaultKind: ScenarioRuntimeControl["kind"],
): ScenarioRuntimeControl["kind"] {
  const text = `${key} ${context}`;
  if (
    /gray|grey|canary|allowlist|whitelist|store_?list|tenant_?list|rollout|percent|ratio|灰度|白名单/iu.test(
      text,
    )
  )
    return "gray_release";
  if (/compat|legacy|deprecated|v1_?mode|兼容/iu.test(text)) return "compat";
  if (/flag|switch|toggle|enable|feature|killswitch|开关/iu.test(text))
    return "feature_flag";
  return defaultKind;
}

function inferEnvironmentsFromText(
  filePath: string,
  text: string,
  fallbackEnv?: string,
) {
  const envs = new Set<string>();
  const pathHit =
    /(?:^|[/_.-])(prod(?:-[a-z0-9]+)?|production|staging|stage|pre(?:-[a-z0-9]+)?|dev|development|canary|gray|uat|qa)(?=[/_.-]|$)/giu;
  for (const m of filePath.matchAll(pathHit)) {
    const val = m[1]?.trim();
    if (val) envs.add(val);
  }
  const envField = /["']?environments?["']?\s*[:=]\s*\[([^\]]+)\]/giu;
  for (const m of text.matchAll(envField)) {
    for (const item of (m[1] ?? "").split(",")) {
      const cleaned = item.trim().replace(/^["']|["']$/gu, "");
      if (cleaned && cleaned.length <= 120) envs.add(cleaned);
    }
  }
  const singleEnv =
    /["']?(?:env|environment|region)["']?\s*[:=]\s*["']?([a-zA-Z0-9_.-]{2,40})["']?/giu;
  for (const m of text.matchAll(singleEnv)) {
    const val = m[1]?.trim();
    if (val && !/^(?:true|false|null|undefined|string|object)$/iu.test(val))
      envs.add(val);
  }
  if (!envs.size && fallbackEnv?.trim())
    envs.add(fallbackEnv.trim().slice(0, 120));
  return [...envs];
}

function detectFunctionDef(line: string): string | undefined {
  const tsFn =
    /(?:^|\s)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/u.exec(
      line,
    );
  if (tsFn?.[1]) return tsFn[1];
  const arrow =
    /(?:^|\s)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/u.exec(
      line,
    );
  if (arrow?.[1]) return arrow[1];
  const pyFn = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/u.exec(line);
  if (pyFn?.[1]) return pyFn[1];
  const goFn = /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(/u.exec(line);
  if (goFn?.[1]) return goFn[1];
  const javaFn =
    /^\s*(?:public|private|protected|static|final|synchronized|override|suspend|async|\s)+[\w<>[\],.?]+\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*(?:throws\s+[\w,\s]+)?\{/u.exec(
      line,
    );
  if (javaFn?.[1] && !IGNORED_CALLEES.has(javaFn[1])) return javaFn[1];
  const method =
    /^\s*(?:public|private|protected|static|async|\s)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{/u.exec(
      line,
    );
  if (
    method?.[1] &&
    !IGNORED_CALLEES.has(method[1]) &&
    method[1] !== "constructor"
  )
    return method[1];
  return undefined;
}

function peekNextFunction(lines: readonly string[], startIdx: number) {
  for (let j = startIdx + 1; j < Math.min(lines.length, startIdx + 5); j++) {
    const fn = detectFunctionDef(lines[j] ?? "");
    if (fn) return fn;
  }
  return undefined;
}

function extractSignalsFromText(
  resource: string,
  filePath: string,
  text: string,
  environment?: string,
  file?: ScenarioRepoFile,
): ExtractedFileSignals {
  const stem = fileStem(filePath);
  const lines = text.split(/\r?\n/u);
  const ids = identifiers(text);
  const definedSymbols: string[] = [];
  const callChains: ScenarioCallChain[] = [];
  const mqConsumers: ScenarioMqConsumer[] = [];
  const registrations: ScenarioRegistration[] = [];
  const compensations: ScenarioCompensation[] = [];
  const detectedControls: ScenarioRuntimeControl[] = [];

  const isEnvFile = ENV_FILE_RE.test(filePath);
  const isConfigFile =
    !IGNORED_CONFIG_FILES.test(filePath) &&
    (isEnvFile || CONFIG_FILE_EXT.test(filePath));
  const fileEnvs = inferEnvironmentsFromText(filePath, text, environment);

  if (isConfigFile) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//"))
        continue;
      const lineNo = i + 1;
      if (isEnvFile) {
        const m = /^([A-Z][A-Z0-9_]{2,})\s*=\s*(.*)$/u.exec(trimmed);
        if (m?.[1]) {
          const key = m[1].slice(0, 200);
          const val = (m[2] ?? "").trim().replace(/^["']|["']$/gu, "");
          ids.add(key);
          detectedControls.push({
            id: slugId(key, `ctrl-env-${lineNo}`),
            kind: classifyControlKind(key, trimmed, "env"),
            key,
            environments: fileEnvs.length ? fileEnvs : ["default"],
            condition: `${filePath} defines ${key}=${val || "(empty)"}`.slice(
              0,
              500,
            ),
            resource: withLine(resource, lineNo),
            ...(val ? { defaultValue: val.slice(0, 200) } : {}),
          });
        }
        continue;
      }

      const cronMatch =
        /["']?(?:cron|schedule)["']?\s*[:=]\s*["']([^"'\n]{3,80})["']/iu.exec(
          trimmed,
        );
      if (cronMatch?.[1]) {
        registrations.push({
          kind: "cron",
          target: `${stem}:${cronMatch[1].trim()}`,
          resource,
          line: lineNo,
        });
      }

      const topicMatch =
        /["']?(?:topic|queue|event_?topic)["']?\s*[:=]\s*["']?([A-Za-z0-9_.:/-]{2,120})["']?/iu.exec(
          trimmed,
        );
      if (topicMatch?.[1]) {
        const windowText = lines
          .slice(i, Math.min(lines.length, i + 6))
          .join(" ");
        const handlerMatch =
          /["']?(?:consumer|handler|listener|subscriber)["']?\s*[:=]\s*["']?([A-Za-z0-9_.:/-]{2,120})["']?/iu.exec(
            windowText,
          );
        if (handlerMatch?.[1]) {
          mqConsumers.push({
            topic: topicMatch[1],
            role: "consumer",
            handler: handlerMatch[1],
            resource,
            line: lineNo,
          });
        }
      }

      const keyMatch =
        /^\s*"([A-Za-z0-9_.-]{2,120})"\s*:\s*(.*)$/u.exec(line) ??
        /^\s*([A-Za-z][A-Za-z0-9_.-]{1,120})\s*[:=]\s*(.*)$/u.exec(line);
      if (!keyMatch?.[1]) continue;
      const key = keyMatch[1];
      const rawVal = (keyMatch[2] ?? "").trim().replace(/,\s*$/u, "");
      if (IGNORED_CONFIG_KEYS.has(key.toLowerCase())) continue;
      if (!CONTROL_KEY_RE.test(key) && !/^[A-Z][A-Z0-9_]{3,}$/u.test(key))
        continue;
      ids.add(key);
      const isBlock = rawVal === "{" || rawVal === "";
      const blockSlice = isBlock
        ? lines.slice(i + 1, Math.min(lines.length, i + 8)).join("\n")
        : "";
      const localEnvs = isBlock
        ? inferEnvironmentsFromText(filePath, blockSlice, undefined)
        : [];
      const envs = localEnvs.length
        ? localEnvs
        : fileEnvs.length
          ? fileEnvs
          : ["default"];
      const enabledInBlock =
        /["']?(?:enabled|active|default|value)["']?\s*[:=]\s*["']?([^"',}\s]+)["']?/iu.exec(
          blockSlice,
        )?.[1];
      const scalarVal =
        !isBlock && !rawVal.startsWith("[") && !rawVal.startsWith("{")
          ? rawVal.replace(/^["']|["']$/gu, "")
          : enabledInBlock;
      const condDetail = isBlock
        ? blockSlice.replace(/\s+/gu, " ").trim().slice(0, 260)
        : rawVal.slice(0, 260);
      detectedControls.push({
        id: slugId(key, `ctrl-cfg-${lineNo}`),
        kind: classifyControlKind(key, `${filePath} ${condDetail}`, "config"),
        key,
        environments: envs,
        condition:
          `${filePath} ${key}${condDetail ? ": " + condDetail : ""}`.slice(
            0,
            500,
          ),
        resource: withLine(resource, lineNo),
        ...(scalarVal ? { defaultValue: scalarVal.slice(0, 200) } : {}),
      });
    }
    return {
      resource,
      file,
      stem,
      ids,
      definedSymbols,
      callChains,
      mqConsumers,
      registrations,
      compensations,
      detectedControls,
    };
  }

  const constStrings = new Map<string, string>();
  for (const l of lines) {
    const cm =
      /(?:const|let|var|final\s+String|val)\s+([A-Z][A-Z0-9_]{2,})\s*=\s*["'`]([^"'`\n]{2,120})["'`]/u.exec(
        l,
      ) ??
      /^\s*([A-Z][A-Z0-9_]{2,})\s*=\s*["']([^"'\n]{2,120})["']\s*$/u.exec(l);
    if (cm?.[1] && cm[2]) constStrings.set(cm[1], cm[2]);
  }
  const resolveConstArg = (literal?: string, ident?: string) =>
    literal ?? (ident ? constStrings.get(ident) : undefined);

  let currentFn = stem;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (
      !trimmed ||
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*") ||
      trimmed.startsWith("* ")
    )
      continue;
    const lineNo = i + 1;

    const fnDef = detectFunctionDef(line);
    if (fnDef) {
      currentFn = fnDef;
      if (!definedSymbols.includes(fnDef)) definedSymbols.push(fnDef);
      ids.add(fnDef);
    }

    const routeExprs: Array<{
      kind: ScenarioRegistration["kind"];
      target: string;
      handler?: string;
    }> = [];
    const jsRoute =
      /\b(?:app|router|server|api|hono|fastify|express)\.(get|post|put|delete|patch|all)\s*\(\s*["'`]([^"'`\s]+)["'`](?:\s*,\s*(?:[^,)]*,\s*)?([A-Za-z_$][\w$.]*))?/iu.exec(
        line,
      );
    if (jsRoute?.[1] && jsRoute[2]) {
      const routePath = jsRoute[2];
      const kind: ScenarioRegistration["kind"] = /webhook/iu.test(routePath)
        ? "webhook"
        : /callback/iu.test(routePath)
          ? "callback"
          : "route";
      routeExprs.push({
        kind,
        target: `${jsRoute[1].toUpperCase()} ${routePath}`,
        handler: jsRoute[3],
      });
    }
    const pyRoute =
      /@\s*(?:app|router|bp|blueprint)\.(get|post|put|delete|patch|route)\s*\(\s*["']([^"'\s]+)["']/iu.exec(
        line,
      );
    if (pyRoute?.[1] && pyRoute[2]) {
      const routePath = pyRoute[2];
      const kind: ScenarioRegistration["kind"] = /webhook/iu.test(routePath)
        ? "webhook"
        : /callback/iu.test(routePath)
          ? "callback"
          : "route";
      const verb =
        pyRoute[1].toLowerCase() === "route"
          ? "ROUTE"
          : pyRoute[1].toUpperCase();
      routeExprs.push({
        kind,
        target: `${verb} ${routePath}`,
        handler: peekNextFunction(lines, i),
      });
    }
    const javaRoute =
      /@(GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RequestMapping)\s*\((?:[^)]*(?:value|path)\s*=\s*)?["']([^"'\s]+)["']/u.exec(
        line,
      );
    if (javaRoute?.[1] && javaRoute[2]) {
      const routePath = javaRoute[2];
      const verb = javaRoute[1].replace(/Mapping$/u, "").toUpperCase();
      const kind: ScenarioRegistration["kind"] = /webhook/iu.test(routePath)
        ? "webhook"
        : /callback/iu.test(routePath)
          ? "callback"
          : "route";
      routeExprs.push({
        kind,
        target: `${verb} ${routePath}`,
        handler: peekNextFunction(lines, i),
      });
    }
    const goRoute =
      /\b(?:mux|r|router|e|http|gin|chi)\.(HandleFunc|Handle|GET|POST|PUT|DELETE|PATCH)\s*\(\s*"([^"\s]+)"(?:\s*,\s*([A-Za-z_][\w.]*))?/u.exec(
        line,
      );
    if (goRoute?.[1] && goRoute[2]) {
      const routePath = goRoute[2];
      const kind: ScenarioRegistration["kind"] = /webhook/iu.test(routePath)
        ? "webhook"
        : /callback/iu.test(routePath)
          ? "callback"
          : "route";
      routeExprs.push({
        kind,
        target: `${goRoute[1].toUpperCase()} ${routePath}`,
        handler: goRoute[3],
      });
    }
    const webhookReg =
      /\b(?:addWebhook|registerWebhook|onWebhook|handleWebhook)\s*\(\s*["'`]?([A-Za-z0-9_./:-]+)["'`]?(?:\s*,\s*([A-Za-z_$][\w$.]*))?/u.exec(
        line,
      );
    if (webhookReg?.[1]) {
      routeExprs.push({
        kind: "webhook",
        target: webhookReg[1],
        handler: webhookReg[2],
      });
    }
    const callbackReg =
      /\b(?:registerCallback|onCallback|addCallback|setCallback)\s*\(\s*["'`]?([A-Za-z0-9_./:-]+)["'`]?(?:\s*,\s*([A-Za-z_$][\w$.]*))?/u.exec(
        line,
      );
    if (callbackReg?.[1]) {
      routeExprs.push({
        kind: "callback",
        target: callbackReg[1],
        handler: callbackReg[2],
      });
    }
    const cronReg =
      /\b(?:cron\.schedule|scheduleJob|registerCron|addCron|AddFunc)\s*\(\s*["'`]([^"'`]+)["'`](?:\s*,\s*([A-Za-z_$][\w$.]*))?/u.exec(
        line,
      );
    if (cronReg?.[1]) {
      routeExprs.push({
        kind: "cron",
        target: cronReg[2] ?? cronReg[1],
        handler: cronReg[2],
      });
    }
    const javaCron = /@Scheduled\s*\(([^)]+)\)/u.exec(line);
    if (javaCron?.[1]) {
      const nextFn = peekNextFunction(lines, i);
      routeExprs.push({
        kind: "cron",
        target: nextFn ?? javaCron[1].trim(),
        handler: nextFn,
      });
    }
    const pyCron =
      /@(?:scheduler|celery)\.(?:scheduled_job|periodic_task|task)\s*\(([^)]*)\)/u.exec(
        line,
      );
    if (pyCron) {
      const nextFn = peekNextFunction(lines, i);
      routeExprs.push({
        kind: "cron",
        target: nextFn ?? (pyCron[1]?.trim() || "scheduled_task"),
        handler: nextFn,
      });
    }
    for (const reg of routeExprs) {
      registrations.push({
        kind: reg.kind,
        target: reg.target,
        resource,
        line: lineNo,
      });
      ids.add(reg.target);
      if (reg.handler && !IGNORED_CALLEES.has(reg.handler)) {
        callChains.push({
          from: reg.target,
          to: reg.handler,
          symbol: reg.handler,
          kind: `${reg.kind}_handler`,
          resource,
          line: lineNo,
        });
      }
    }

    const pubCall =
      /\b(?:[\w$]+\.)?(?:publish|emit|produce|sendEvent|publishEvent|sendMessage|enqueue|dispatchEvent|convertAndSend|SendMessage|Publish|Produce|basic_publish)\s*\(\s*(?:topic\s*=\s*|routing_key\s*=\s*)?(?:["'`]([^"'`\n]{2,120})["'`]|([A-Z][A-Z0-9_]{2,}))/u.exec(
        line,
      );
    const pubTopic = resolveConstArg(pubCall?.[1], pubCall?.[2]);
    if (pubTopic) {
      ids.add(pubTopic);
      mqConsumers.push({
        topic: pubTopic,
        role: "publisher",
        handler: currentFn,
        resource,
        line: lineNo,
      });
      callChains.push({
        from: currentFn,
        to: pubTopic,
        symbol: pubTopic,
        kind: "event_publish",
        resource,
        line: lineNo,
      });
    }
    const pubObj =
      /\b(?:producer|kafka|mq|bus|broker)\.(?:send|publish|produce)\s*\(\s*\{[^}]*topic\s*:\s*(?:["'`]([^"'`]+)["'`]|([A-Z][A-Z0-9_]{2,}))/u.exec(
        line,
      );
    const pubObjTopic = resolveConstArg(pubObj?.[1], pubObj?.[2]);
    if (pubObjTopic) {
      ids.add(pubObjTopic);
      mqConsumers.push({
        topic: pubObjTopic,
        role: "publisher",
        handler: currentFn,
        resource,
        line: lineNo,
      });
      callChains.push({
        from: currentFn,
        to: pubObjTopic,
        symbol: pubObjTopic,
        kind: "event_publish",
        resource,
        line: lineNo,
      });
    }
    const subCall =
      /\b(?:(?:[\w$]+\.)?(?:subscribe|consume|onEvent|addListener|registerConsumer|listen|onMessage|Subscribe|Consume)|(?:bus|broker|mq|events?|emitter|queue|pubsub|topic)\.on)\s*\(\s*\[?\s*(?:topic\s*=\s*)?(?:["'`]([^"'`\n]{2,120})["'`]|([A-Z][A-Z0-9_]{2,}))\]?(?:\s*,\s*([A-Za-z_$][\w$.]*))?/u.exec(
        line,
      );
    const subTopic = resolveConstArg(subCall?.[1], subCall?.[2]);
    if (subTopic) {
      const handler = subCall?.[3] || currentFn;
      ids.add(subTopic);
      mqConsumers.push({
        topic: subTopic,
        role: "consumer",
        handler,
        resource,
        line: lineNo,
      });
      callChains.push({
        from: subTopic,
        to: handler,
        symbol: subTopic,
        kind: "event_consume",
        resource,
        line: lineNo,
      });
    }
    const kafkaConsumerCtor =
      /\bKafkaConsumer\s*\(\s*(?:["']([^"'\n]{2,120})["']|([A-Z][A-Z0-9_]{2,}))/u.exec(
        line,
      );
    const kafkaConsumerTopic = resolveConstArg(
      kafkaConsumerCtor?.[1],
      kafkaConsumerCtor?.[2],
    );
    if (kafkaConsumerTopic) {
      ids.add(kafkaConsumerTopic);
      mqConsumers.push({
        topic: kafkaConsumerTopic,
        role: "consumer",
        handler: currentFn,
        resource,
        line: lineNo,
      });
      callChains.push({
        from: kafkaConsumerTopic,
        to: currentFn,
        symbol: kafkaConsumerTopic,
        kind: "event_consume",
        resource,
        line: lineNo,
      });
    }
    const subObj =
      /\bconsumer\.subscribe\s*\(\s*\{[^}]*topic\s*:\s*(?:["'`]([^"'`]+)["'`]|([A-Z][A-Z0-9_]{2,}))/u.exec(
        line,
      );
    const subObjTopic = resolveConstArg(subObj?.[1], subObj?.[2]);
    if (subObjTopic) {
      ids.add(subObjTopic);
      mqConsumers.push({
        topic: subObjTopic,
        role: "consumer",
        handler: currentFn,
        resource,
        line: lineNo,
      });
      callChains.push({
        from: subObjTopic,
        to: currentFn,
        symbol: subObjTopic,
        kind: "event_consume",
        resource,
        line: lineNo,
      });
    }
    const javaMq =
      /@(?:KafkaListener|RabbitListener|JmsListener|EventListener|RocketMQMessageListener)\s*\([^)]*(?:topics?|queues?|value)\s*=\s*\{?\s*"([^"]+)"/u.exec(
        line,
      );
    if (javaMq?.[1]) {
      const topic = javaMq[1];
      const handler = peekNextFunction(lines, i) ?? currentFn;
      ids.add(topic);
      mqConsumers.push({
        topic,
        role: "consumer",
        handler,
        resource,
        line: lineNo,
      });
      callChains.push({
        from: topic,
        to: handler,
        symbol: topic,
        kind: "event_consume",
        resource,
        line: lineNo,
      });
    }
    const pyMq =
      /@(?:consumer|broker|bus|event_bus|app)\.(?:subscribe|consume|on_event|listener)\s*\(\s*["']([^"']+)["']/u.exec(
        line,
      );
    if (pyMq?.[1]) {
      const topic = pyMq[1];
      const handler = peekNextFunction(lines, i) ?? currentFn;
      ids.add(topic);
      mqConsumers.push({
        topic,
        role: "consumer",
        handler,
        resource,
        line: lineNo,
      });
      callChains.push({
        from: topic,
        to: handler,
        symbol: topic,
        kind: "event_consume",
        resource,
        line: lineNo,
      });
    }

    const compMatchers: Array<[ScenarioCompensation["kind"], RegExp]> = [
      [
        "retry",
        /\b(retry[A-Za-z0-9_]*|[a-z0-9_]+_retry|withRetry|enqueueRetry|dlq[A-Za-z0-9_]*|[a-z0-9_]+_dlq|deadLetter[A-Za-z0-9_]*)\b/u,
      ],
      [
        "compensate",
        /\b(compensat[A-Za-z0-9_]*|rollback[A-Za-z0-9_]*|revert[A-Za-z0-9_]*|[a-z0-9_]+_(?:compensate|rollback|revert))\b/u,
      ],
      [
        "reconcile",
        /\b(reconcil[A-Za-z0-9_]*|activeQuery[A-Za-z0-9_]*|poll[A-Za-z0-9_]*Status|sync[A-Za-z0-9_]*State|[a-z0-9_]+_reconcil[a-z0-9_]*)\b/u,
      ],
      [
        "fallback",
        /\b(fallback[A-Za-z0-9_]*|[a-z0-9_]+_fallback|degrade[A-Za-z0-9_]*|circuitBreak[A-Za-z0-9_]*|onFailure[A-Za-z0-9_]*)\b/u,
      ],
    ];
    for (const [kind, re] of compMatchers) {
      const m = re.exec(line);
      if (m?.[1]) {
        compensations.push({
          kind,
          symbol: m[1],
          resource,
          line: lineNo,
        });
        ids.add(m[1]);
      }
    }
    if (/@(?:Retryable|retry)\b/u.test(line)) {
      const target = peekNextFunction(lines, i) ?? currentFn;
      compensations.push({
        kind: "retry",
        symbol: target,
        resource,
        line: lineNo,
      });
    }

    const envMatches = [
      ...line.matchAll(
        /(?:process|Bun)\.env\.([A-Z][A-Z0-9_]{2,})|(?:process|Bun)\.env\[["']([A-Z][A-Z0-9_]{2,})["']\]|os\.(?:environ\.get|getenv)\s*\(\s*["']([A-Z][A-Z0-9_]{2,})["']|os\.environ\[["']([A-Z][A-Z0-9_]{2,})["']\]|os\.Getenv\s*\(\s*"([A-Z][A-Z0-9_]{2,})"|System\.getenv\s*\(\s*"([A-Z][A-Z0-9_]{2,})"/gu,
      ),
    ];
    for (const m of envMatches) {
      const rawKey = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6];
      if (!rawKey) continue;
      const key = rawKey.slice(0, 200);
      ids.add(key);
      const defVal = /(?:\?\?|\|\||,)\s*["'`]([^"'`\n]{1,120})["'`]/u.exec(
        line.slice(m.index ?? 0),
      )?.[1];
      const localEnvs = inferEnvironmentsFromText(filePath, line, environment);
      detectedControls.push({
        id: slugId(key, `ctrl-env-${lineNo}`),
        kind: classifyControlKind(key, trimmed, "env"),
        key,
        environments: localEnvs.length
          ? localEnvs
          : fileEnvs.length
            ? fileEnvs
            : ["default"],
        condition: trimmed.slice(0, 500),
        resource: withLine(resource, lineNo),
        ...(defVal ? { defaultValue: defVal.slice(0, 200) } : {}),
      });
    }
    const springVal =
      /@Value\s*\(\s*"\$\{([^:}"]+)(?::([^}"]*))?\}"\s*\)/u.exec(line);
    if (springVal?.[1]) {
      const key = springVal[1].trim().slice(0, 200);
      ids.add(key);
      detectedControls.push({
        id: slugId(key, `ctrl-spring-${lineNo}`),
        kind: classifyControlKind(key, trimmed, "config"),
        key,
        environments: fileEnvs.length ? fileEnvs : ["default"],
        condition: trimmed.slice(0, 500),
        resource: withLine(resource, lineNo),
        ...(springVal[2] ? { defaultValue: springVal[2].slice(0, 200) } : {}),
      });
    }
    const flagCalls = [
      ...line.matchAll(
        /\b(?:isFeatureEnabled|isEnabled|featureFlag|getFlag|hasFlag|checkFlag|isGrayEnabled|isCanary|inAllowlist|isAllowedStore|isAllowedTenant|getConfig|getSwitch|readFlag)\s*\(\s*["'`]([^"'`\n]{2,120})["'`]/gu,
      ),
    ];
    for (const m of flagCalls) {
      const key = m[1];
      if (!key) continue;
      ids.add(key);
      const localEnvs = inferEnvironmentsFromText(filePath, line, environment);
      detectedControls.push({
        id: slugId(key, `ctrl-flag-${lineNo}`),
        kind: classifyControlKind(key, trimmed, "feature_flag"),
        key,
        environments: localEnvs.length
          ? localEnvs
          : fileEnvs.length
            ? fileEnvs
            : ["default"],
        condition: trimmed.slice(0, 500),
        resource: withLine(resource, lineNo),
      });
    }

    if (!routeExprs.length) {
      for (const m of line.matchAll(
        /\b([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/gu,
      )) {
        const obj = m[1];
        const method = m[2];
        if (
          !obj ||
          !method ||
          IGNORED_OBJECTS.has(obj) ||
          IGNORED_CALLEES.has(method)
        )
          continue;
        const target = `${obj}.${method}`;
        if (target === currentFn) continue;
        const kind = /^(?:http|fetch|axios|client|api|gateway)/iu.test(obj)
          ? "http_call"
          : "service_call";
        callChains.push({
          from: currentFn,
          to: target,
          symbol: method,
          kind,
          resource,
          line: lineNo,
        });
      }
      for (const m of line.matchAll(
        /(?<![.\w$])([A-Za-z_$][A-Za-z0-9_$]{3,})\s*\(/gu,
      )) {
        const callee = m[1];
        if (!callee || IGNORED_CALLEES.has(callee) || callee === currentFn)
          continue;
        const prefix = line.slice(0, m.index ?? 0);
        if (
          /\b(?:function|def|func|class|new|interface|type)\s*$/u.test(prefix)
        )
          continue;
        if (!/[a-z][A-Z]|_/u.test(callee)) continue;
        callChains.push({
          from: currentFn,
          to: callee,
          symbol: callee,
          kind: "call",
          resource,
          line: lineNo,
        });
      }
    }
  }

  return {
    resource,
    file,
    stem,
    ids,
    definedSymbols,
    callChains,
    mqConsumers,
    registrations,
    compensations,
    detectedControls,
  };
}

function dedupControls(
  controls: readonly ScenarioRuntimeControl[],
): ScenarioRuntimeControl[] {
  const byKey = new Map<string, ScenarioRuntimeControl>();
  for (const ctrl of controls) {
    const k = ctrl.key.toLowerCase();
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, {
        ...ctrl,
        environments: ctrl.environments.length
          ? [...new Set(ctrl.environments)]
          : ["default"],
      });
    } else {
      const mergedEnvs = [
        ...new Set([
          ...prev.environments.filter((e) => e !== "default"),
          ...ctrl.environments.filter((e) => e !== "default"),
        ]),
      ];
      byKey.set(k, {
        ...prev,
        kind:
          prev.kind === "config" && ctrl.kind !== "config"
            ? ctrl.kind
            : prev.kind,
        environments: mergedEnvs.length ? mergedEnvs : ["default"],
        resource: prev.resource ?? ctrl.resource,
        defaultValue: prev.defaultValue ?? ctrl.defaultValue,
      });
    }
  }
  return [...byKey.values()];
}

function dedupBy<T>(items: readonly T[], keyFn: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const k = keyFn(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

function findReverseCallers(
  allSignals: readonly ExtractedFileSignals[],
  targetSymbols: ReadonlySet<string>,
  targetRoutes: ReadonlySet<string>,
  registrationLines: ReadonlySet<string>,
): ScenarioReverseCaller[] {
  const callers: ScenarioReverseCaller[] = [];
  const symbolList = [...targetSymbols].filter(
    (s) => s.length >= 4 && !IGNORED_CALLEES.has(s),
  );
  const routeList = [...targetRoutes].filter((r) => r.startsWith("/"));
  if (!symbolList.length && !routeList.length) return callers;

  for (const sig of allSignals) {
    const file = sig.file;
    if (!file?.text || CONFIG_FILE_EXT.test(file.path)) continue;
    const lines = file.text.split(/\r?\n/u);
    let currentFn = sig.stem;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const lineNo = i + 1;
      const fnDef = detectFunctionDef(line);
      if (fnDef) currentFn = fnDef;
      const lineKey = `${sig.resource}:${lineNo}`;
      const isRegLine = registrationLines.has(lineKey);
      for (const sym of symbolList) {
        if (!line.includes(sym)) continue;
        if (fnDef === sym || currentFn === sym) continue;
        const callPattern = new RegExp(
          `(?:^|[^\\w$])${sym.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*\\(`,
          "u",
        );
        if (!callPattern.test(line)) continue;
        callers.push({
          caller: currentFn,
          target: sym,
          resource: sig.resource,
          line: lineNo,
        });
      }
      if (!isRegLine) {
        for (const route of routeList) {
          if (!line.includes(route)) continue;
          callers.push({
            caller: currentFn,
            target: route,
            resource: sig.resource,
            line: lineNo,
          });
        }
      }
    }
  }
  return dedupBy(
    callers,
    (c) => `${c.caller}|${c.target}|${c.resource ?? ""}`,
  ).slice(0, 60);
}

export function extractRepoSignals(
  repoFiles: readonly ScenarioRepoFile[],
  environment?: string,
) {
  const perFile = repoFiles.map((file) =>
    extractSignalsFromText(
      repoFileResource(file),
      file.path,
      file.text,
      environment,
      file,
    ),
  );
  const registrations = dedupBy(
    perFile.flatMap((s) => s.registrations),
    (r) => `${r.kind}|${r.target}|${r.resource ?? ""}`,
  );
  const targetSymbols = new Set(perFile.flatMap((s) => s.definedSymbols));
  const targetRoutes = new Set(
    registrations.flatMap((r) => {
      const m = /(\/[\w{}:./-]+)/u.exec(r.target);
      return m?.[1] ? [m[1]] : [];
    }),
  );
  const registrationLines = new Set(
    registrations.map((r) => `${r.resource ?? ""}:${r.line ?? 0}`),
  );
  return {
    perFile,
    callChains: dedupBy(
      perFile.flatMap((s) => s.callChains),
      (c) => `${c.from}|${c.to}|${c.symbol}|${c.resource ?? ""}`,
    ),
    reverseCallers: findReverseCallers(
      perFile,
      targetSymbols,
      targetRoutes,
      registrationLines,
    ),
    mqConsumers: dedupBy(
      perFile.flatMap((s) => s.mqConsumers),
      (m) => `${m.role}|${m.topic}|${m.handler}|${m.resource ?? ""}`,
    ),
    registrations,
    compensations: dedupBy(
      perFile.flatMap((s) => s.compensations),
      (c) => `${c.kind}|${c.symbol}|${c.resource ?? ""}`,
    ),
    detectedControls: dedupControls(perFile.flatMap((s) => s.detectedControls)),
  };
}

function inferStepDirection(
  candidate: ScenarioCandidate,
  mqConsumers: readonly ScenarioMqConsumer[],
): ScenarioStepInput["direction"] {
  const syms = new Set(candidate.symbols);
  const res = candidate.resource ?? "";
  const mqHit = mqConsumers.find(
    (m) =>
      syms.has(m.topic) ||
      syms.has(m.handler) ||
      (m.resource && res && m.resource.includes(sourceKey(res))),
  );
  if (mqHit) return mqHit.role === "publisher" ? "publishes" : "consumes";
  if (candidate.kind === "exception") return "compensates";
  if (candidate.kind === "config") return "gated_by";
  if (candidate.kind === "event") {
    return /publish|emit|produce|send|发布|推送/iu.test(
      `${candidate.title} ${candidate.excerpt}`,
    )
      ? "publishes"
      : "consumes";
  }
  if (candidate.kind === "data") {
    return /insert|update|delete|write|落库|写入|更新/iu.test(
      `${candidate.title} ${candidate.excerpt}`,
    )
      ? "writes"
      : "reads";
  }
  return "calls";
}

function cleanExcerptText(raw: string) {
  return raw
    .replace(/<untrusted-snippet[^>]*>|<\/untrusted-snippet>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function synthesizeDeterministicScenario(input: {
  query: string;
  title?: string;
  environment?: string;
  candidates: readonly ScenarioCandidate[];
  relations: readonly { from: string; to: string; via: string }[];
  callChains: readonly ScenarioCallChain[];
  reverseCallers: readonly ScenarioReverseCaller[];
  mqConsumers: readonly ScenarioMqConsumer[];
  registrations: readonly ScenarioRegistration[];
  compensations: readonly ScenarioCompensation[];
  detectedControls: readonly ScenarioRuntimeControl[];
  repoBaselines: readonly ScenarioRepoBaseline[];
  escalationCandidates: readonly ScenarioEscalationCandidate[];
}) {
  const controls = dedupControls([
    ...input.detectedControls,
    ...input.candidates
      .filter((c) => c.kind === "config")
      .map((c, idx): ScenarioRuntimeControl => ({
        id: slugId(c.symbols[0] ?? c.title, `ctrl-cand-${idx + 1}`),
        kind: classifyControlKind(
          c.symbols[0] ?? c.title,
          `${c.title} ${c.excerpt}`,
          "config",
        ),
        key: (c.symbols[0] ?? c.title).slice(0, 200),
        environments: input.environment ? [input.environment] : ["default"],
        condition: (
          cleanExcerptText(c.excerpt) || `参考配置页 ${c.title}`
        ).slice(0, 500),
        ...(c.resource ? { resource: withLine(c.resource, c.line) } : {}),
      })),
  ]);

  const baseSteps: ScenarioStepInput[] = input.candidates.map((c) => {
    const via = input.relations.find(
      (r) => r.to === c.page && r.via !== "markdown",
    )?.via;
    const symbol = via ?? c.symbols[0];
    return {
      page: c.page,
      kind: c.kind,
      direction: inferStepDirection(c, input.mqConsumers),
      ...(symbol ? { symbol: symbol.slice(0, 200) } : {}),
      action: `核对${c.title}`.slice(0, 500),
    };
  });

  const controlIds = controls.map((c) => c.id);
  const asyncSteps = baseSteps.filter(
    (s) =>
      s.kind === "event" ||
      s.direction === "publishes" ||
      s.direction === "consumes",
  );
  const compSteps = baseSteps.filter(
    (s) => s.kind === "exception" || s.direction === "compensates",
  );
  const asyncPages = new Set(asyncSteps.map((s) => s.page));
  const compPages = new Set(compSteps.map((s) => s.page));
  const syncSteps = baseSteps.filter(
    (s) => !asyncPages.has(s.page) && !compPages.has(s.page),
  );

  const hasAsync =
    asyncSteps.length > 0 ||
    input.mqConsumers.length > 0 ||
    input.registrations.some((r) => r.kind === "cron");
  const hasComp = compSteps.length > 0 || input.compensations.length > 0;

  const primaryReg =
    input.registrations.find((r) => r.kind !== "cron") ??
    input.registrations[0];
  const primaryEntry =
    (
      primaryReg?.target ??
      input.callChains[0]?.from ??
      syncSteps[0]?.symbol ??
      baseSteps[0]?.symbol ??
      input.title ??
      input.query.trim() ??
      "main-entry"
    )
      .trim()
      .slice(0, 300) || "main-entry";

  const chains: ScenarioChain[] = [];
  const syncId = slugId(primaryReg?.kind ?? "main-sync", "main-sync");
  const asyncId = "async-event";
  const compId = "compensation-fallback";

  const syncBranches: ScenarioBranch[] = [
    ...(hasAsync
      ? [
          {
            condition: (input.mqConsumers.length
              ? `触发事件 ${input.mqConsumers[0]!.topic} 或进入异步消费链路`
              : "异步事件或定时调度触发"
            ).slice(0, 500),
            targetChainId: asyncId,
            rationale: "异步解耦或后台续处理路径",
          },
        ]
      : []),
    ...(hasComp
      ? [
          {
            condition: (input.compensations.length
              ? `主链路失败或超时，触发 ${input.compensations[0]!.symbol}`
              : "主链路异常或回滚时触发补偿路径"
            ).slice(0, 500),
            targetChainId: compId,
            rationale: "异常兜底、重试或对账补偿路径",
          },
        ]
      : []),
  ];

  const effectiveSyncSteps = syncSteps.length
    ? syncSteps
    : !hasAsync && !hasComp
      ? baseSteps
      : [];

  if (effectiveSyncSteps.length || !hasAsync) {
    chains.push({
      id: syncId,
      name: (primaryReg ? `主链路 (${primaryReg.target})` : "主同步链路").slice(
        0,
        200,
      ),
      entry: primaryEntry,
      kind: "sync",
      condition: (input.environment
        ? `默认入口（环境：${input.environment}）`
        : "业务主入口触发"
      ).slice(0, 500),
      ...(controlIds.length ? { controlIds } : {}),
      steps: effectiveSyncSteps.map((s) => ({ ...s, chainId: syncId })),
      ...(syncBranches.length ? { branches: syncBranches } : {}),
    });
  }

  if (hasAsync) {
    const cronReg = input.registrations.find((r) => r.kind === "cron");
    const asyncEntry = (
      input.mqConsumers[0]?.topic ??
      cronReg?.target ??
      asyncSteps[0]?.symbol ??
      "async-consumer"
    ).slice(0, 300);
    chains.push({
      id: asyncId,
      name: (input.mqConsumers.length
        ? `异步事件链路 (${input.mqConsumers[0]!.topic})`
        : "异步处理链路"
      ).slice(0, 200),
      entry: asyncEntry,
      kind: "async",
      condition: (input.mqConsumers.length
        ? `发布/消费主题 ${input.mqConsumers
            .map((m) => m.topic)
            .slice(0, 3)
            .join(", ")}`
        : "定时任务或回调事件触发"
      ).slice(0, 500),
      ...(controlIds.length ? { controlIds } : {}),
      steps: asyncSteps.map((s) => ({ ...s, chainId: asyncId })),
      ...(hasComp
        ? {
            branches: [
              {
                condition: "异步消费失败或死信重放触发补偿",
                targetChainId: compId,
                rationale: "保障异步最终一致性",
              },
            ],
          }
        : {}),
    });
  }

  if (hasComp) {
    const compEntry = (
      input.compensations[0]?.symbol ??
      compSteps[0]?.symbol ??
      "compensation"
    ).slice(0, 300);
    chains.push({
      id: compId,
      name: (input.compensations.length
        ? `异常补偿链路 (${input.compensations[0]!.symbol})`
        : "异常与补偿链路"
      ).slice(0, 200),
      entry: compEntry,
      kind:
        input.compensations[0]?.kind === "fallback"
          ? "fallback"
          : "compensation",
      condition: "主链路或异步链路异常、超时或状态不一致时触发",
      steps: compSteps.map((s) => ({ ...s, chainId: compId })),
    });
  }

  const pageToChain = new Map<string, string>();
  for (const chain of chains)
    for (const step of chain.steps)
      if (!pageToChain.has(step.page)) pageToChain.set(step.page, chain.id);

  const claimBindings: ScenarioClaimBinding[] = [];
  const seenClaims = new Set<string>();
  const addClaim = (binding: ScenarioClaimBinding) => {
    const k = `${binding.resource}|${binding.statement}`;
    if (seenClaims.has(k) || claimBindings.length >= 24) return;
    seenClaims.add(k);
    claimBindings.push(binding);
  };

  for (const c of input.candidates) {
    const res = c.resource ? withLine(c.resource, c.line) : c.page;
    const excerpt = cleanExcerptText(c.excerpt);
    const statement = (
      excerpt ? `${c.title}：${excerpt}` : `关联文档「${c.title}」（${c.kind}）`
    ).slice(0, 300);
    const chainId = pageToChain.get(c.page) ?? chains[0]?.id;
    addClaim({
      id: slugId(c.symbols[0] ?? c.title, `claim-${claimBindings.length + 1}`),
      statement,
      resource: res,
      ...(chainId ? { chainId } : {}),
      ...(c.kind === "config" && controlIds.length ? { controlIds } : {}),
      ...(c.revision ? { revision: c.revision } : {}),
      ...((c.sourceVersion ?? c.version)
        ? { version: c.sourceVersion ?? c.version }
        : {}),
      ...(input.environment
        ? { environment: input.environment.slice(0, 120) }
        : {}),
    });
  }

  for (const ctrl of controls) {
    if (!ctrl.resource) continue;
    addClaim({
      id: slugId(`ctrl-${ctrl.key}`, `claim-ctrl-${claimBindings.length + 1}`),
      statement:
        `运行时控制 ${ctrl.key}（${ctrl.kind}，环境：${ctrl.environments.join("/")}）：${ctrl.condition}`.slice(
          0,
          300,
        ),
      resource: ctrl.resource,
      controlIds: [ctrl.id],
      ...(chains[0]?.id ? { chainId: chains[0].id } : {}),
      ...((input.environment ?? ctrl.environments[0])
        ? {
            environment: (input.environment ?? ctrl.environments[0])!.slice(
              0,
              120,
            ),
          }
        : {}),
    });
  }

  const boundaryLines = [
    `- **业务目标**：${input.query.trim()}`,
    ...(input.environment ? [`- **目标环境**：\`${input.environment}\``] : []),
    ...(input.reverseCallers.length
      ? [
          `- **上游调用方**：${input.reverseCallers
            .slice(0, 8)
            .map(
              (rc) =>
                `\`${rc.caller}\` → \`${rc.target}\`${rc.resource ? `（\`${withLine(rc.resource, rc.line)}\`）` : ""}`,
            )
            .join("；")}`,
        ]
      : []),
    ...(input.repoBaselines.length
      ? [
          `- **代码基线**：${input.repoBaselines
            .map(
              (b) =>
                `\`${b.repository}${b.branch ? "@" + b.branch : ""}\` (${b.commitSha.slice(0, 12)})`,
            )
            .join("；")}`,
        ]
      : []),
  ];

  const chainLines: string[] = [];
  for (const chain of chains) {
    chainLines.push(
      `### ${chain.name}（\`${chain.id}\` · ${chain.kind}）`,
      `- **入口**：\`${chain.entry}\``,
      ...(chain.condition ? [`- **触发条件**：${chain.condition}`] : []),
      ...(chain.controlIds?.length
        ? [
            `- **关联开关**：${chain.controlIds.map((id) => `\`${id}\``).join("、")}`,
          ]
        : []),
      ...chain.steps.map(
        (s, idx) =>
          `${idx + 1}. ${s.action}（\`${s.page}\`${s.symbol ? ` · \`${s.symbol}\`` : ""}${s.direction ? ` · ${s.direction}` : ""}）`,
      ),
      ...(chain.branches ?? []).map(
        (b) =>
          `- 分支 → \`${b.targetChainId}\`：${b.condition}${b.rationale ? `（${b.rationale}）` : ""}`,
      ),
    );
  }
  if (input.registrations.length) {
    chainLines.push(
      "### 注册入口与调度",
      ...input.registrations
        .slice(0, 12)
        .map(
          (r) =>
            `- [${r.kind}] \`${r.target}\`${r.resource ? ` · \`${withLine(r.resource, r.line)}\`` : ""}`,
        ),
    );
  }
  if (input.callChains.length) {
    chainLines.push(
      "### 关键调用链",
      ...input.callChains
        .slice(0, 15)
        .map(
          (c) =>
            `- \`${c.from}\` → \`${c.to}\`（\`${c.symbol}\` · ${c.kind}${c.resource ? ` · \`${withLine(c.resource, c.line)}\`` : ""}）`,
        ),
    );
  }
  if (input.mqConsumers.length) {
    chainLines.push(
      "### 消息发布与消费关系",
      ...input.mqConsumers
        .slice(0, 15)
        .map(
          (m) =>
            `- [${m.role}] \`${m.topic}\` → \`${m.handler}\`${m.resource ? ` · \`${withLine(m.resource, m.line)}\`` : ""}`,
        ),
    );
  }

  const controlLines = controls.length
    ? controls.map(
        (c) =>
          `- **${c.key}**（\`${c.kind}\` · 环境：${c.environments.join(" / ")}）：${c.condition}${c.defaultValue !== undefined ? `（默认：\`${c.defaultValue}\`）` : ""}${c.resource ? ` · \`${c.resource}\`` : ""}`,
      )
    : [
        "- 静态扫描暂未发现显式运行时开关或灰度配置，变更前请结合配置中心核验。",
      ];

  const compLines = [
    ...input.compensations.map(
      (c) =>
        `- [${c.kind}] \`${c.symbol}\`${c.resource ? ` · \`${withLine(c.resource, c.line)}\`` : ""}`,
    ),
    ...(!input.compensations.length && !compSteps.length
      ? ["- 暂未发现显式失败重试、对账或异常兜底实现，请人工确认补偿策略。"]
      : []),
    ...(input.escalationCandidates.length
      ? [
          "",
          "### 待人工核验与缺口",
          ...input.escalationCandidates.map(
            (e) =>
              `- [${e.blocking ? "阻断" : "建议"}]（${e.kind}）${e.question}${e.evidenceRef ? ` · \`${e.evidenceRef}\`` : ""}`,
          ),
        ]
      : []),
  ];

  const draftBody = [
    "## 业务边界与核心规则",
    "",
    ...boundaryLines,
    "",
    "## 主链路与分支路径",
    "",
    ...(chainLines.length
      ? chainLines
      : ["- 暂未发现完整调用链，请补充入口文档。"]),
    "",
    "## 运行时开关与生效环境",
    "",
    ...controlLines,
    "",
    "## 异常与补偿机制",
    "",
    ...compLines,
  ].join("\n");

  return {
    chains,
    controls,
    claimBindings,
    repoBaselines: [...input.repoBaselines],
    draftBody,
  };
}

export function investigateScenario(
  query: string,
  request: ScenarioCompile,
  pages: readonly OkfPageSummary[],
  graph: WikiGraph,
  materials: ReadonlyMap<string, Material>,
  repoFiles?: readonly ScenarioRepoFile[],
) {
  const seed = new Set(request.pages),
    inputs = new Set(request.sourceIds);
  const nodes = new Map(graph.nodes.map((n) => [n.id + ".md", n]));
  const symbols = new Set([...(request.symbols ?? []), ...identifiers(query)]);
  const terms = [
    ...new Set(
      [query, ...(request.aliases ?? [])].map(normalize).filter(Boolean),
    ),
  ];
  const tokens = [...new Set(tokenizeOkfBm25(query))];
  const hits = (s: string) => {
    const txt = normalize(s);
    return terms.some((term) => txt.includes(term));
  };
  const knownSources = new Set<string>();
  const index = pages
    .filter(
      (p) =>
        p.scenario === undefined &&
        !isBusinessDomain(p) &&
        p.path !== "wiki/quickstart.md" &&
        p.path !== "quickstart.md",
    )
    .map((p) => {
      const node = nodes.get(p.path);
      const sources = p.sources.flatMap(({ resource }) => {
        const material = materials.get(sourceKey(resource));
        if (!material) return [];
        if (material.snapshot?.sourceId)
          knownSources.add(material.snapshot.sourceId);
        return [material];
      });
      const body = node?.body ?? "";
      const text = [
        p.title,
        ...(p.aliases ?? []),
        p.description ?? "",
        body,
        ...sources.map((m) => m.text),
      ].join("\n");
      const selected =
        seed.has(p.path) ||
        sources.some(
          (m) => m.snapshot?.sourceId && inputs.has(m.snapshot.sourceId),
        );
      const ids = identifiers(text);
      for (const sym of request.symbols ?? [])
        if (text.includes(sym)) ids.add(sym);
      const match: ScenarioCandidate["match"] | undefined = selected
        ? "selected"
        : hits(text) || [...symbols].some((id) => ids.has(id))
          ? "query"
          : undefined;
      const active = publicationState(p) === "current";
      const score =
        active && !match && !inputs.size && !seed.size && !symbols.size
          ? scenarioTermScore(
              tokens,
              normalize([p.title, ...(p.aliases ?? [])].join(" ")),
              normalize(text),
            )
          : 0;
      return {
        p,
        node,
        body,
        sources,
        ids,
        score,
        match: active || selected ? match : undefined,
        active,
      };
    });
  if (!index.some((c) => c.match)) {
    const best = index.reduce((score, c) => Math.max(score, c.score), 0);
    if (best) for (const c of index) if (c.score === best) c.match = "query";
  }
  const origins = new Map<string, string[]>();
  const linked = new Map<string, string>();
  for (const item of index) {
    if (!item.match) continue;
    for (const id of item.ids) {
      symbols.add(id);
      const from = origins.get(id) ?? [];
      from.push(item.p.path);
      origins.set(id, from);
    }
    for (const id of [
      ...(item.node?.links ?? []),
      ...(item.node?.backlinks ?? []),
    ])
      linked.set(id + ".md", item.p.path);
  }
  const relations: ScenarioCompilation["relations"] = [];
  const candidates: ScenarioCandidate[] = [];
  const unresolved: string[] = [];
  const conflictingEdges: Array<{ source: string; target: string }> = [];
  const matchedPageSignals: ExtractedFileSignals[] = [];

  for (const { p, body, sources, ids, match, active } of index) {
    const matched = [...ids].filter((id) => symbols.has(id));
    const from = linked.get(p.path);
    const reason =
      match ??
      (active && matched.length
        ? "identifier"
        : active && from
          ? "linked"
          : undefined);
    if (!reason) continue;
    for (const id of matched)
      for (const origin of origins.get(id) ?? []) {
        if (origin !== p.path && (!match || origin < p.path))
          relations.push({ from: origin, to: p.path, via: id });
      }
    if (reason === "linked" && from)
      relations.push({ from, to: p.path, via: "markdown" });
    const relevant = (l: string) =>
      matched.some((id) => l.includes(id)) || hits(l);
    const material = sources.find((m) => relevant(m.text)) ?? sources[0];
    const lines = (material?.text || body).split(/\r?\n/u);
    let line = lines.findIndex(relevant);
    if (line < 0 && match === "query") {
      let top = 0;
      lines.forEach((l, i) => {
        const value = normalize(l);
        const count = tokens.filter(
          (t) => t.length > 1 && value.includes(t),
        ).length;
        if (count > top) {
          top = count;
          line = i;
        }
      });
    }
    if (line < 0)
      line = lines.findIndex((l) => l.trim() && !l.trimStart().startsWith("#"));
    line = Math.max(0, line);
    const quote = (lines[line] ?? "").trim().slice(0, 500);
    const ref = material?.snapshot;
    candidates.push({
      page: p.path,
      title: p.title,
      status: p.status,
      version: p.versionHash,
      kind: dependencyKind(p.title + " " + quote),
      match: reason,
      symbols: matched,
      resource: material?.resource,
      sourceId: ref?.sourceId,
      sourceVersion: ref?.version,
      revision: ref?.revision,
      line: line + 1,
      excerpt: material
        ? formatUntrustedSnippet(material.resource, quote)
        : quote,
    });
    matchedPageSignals.push(
      extractSignalsFromText(
        material?.resource ?? p.path,
        p.path,
        material?.text ? `${body}\n${material.text}` : body,
        request.environment,
      ),
    );
    if (!active) unresolved.push("关联文档尚未发布或已过期：" + p.title);
  }
  const selected = new Set(candidates.map((p) => p.page));
  for (const p of seed)
    if (!selected.has(p)) unresolved.push("找不到关联文档：" + p);
  for (const id of request.symbols ?? [])
    if (!candidates.some((c) => c.symbols.includes(id)))
      unresolved.push("未查到标识：" + id);
  for (const e of graph.edges)
    if (
      e.relation === "contradicts" &&
      selected.has(e.source + ".md") &&
      selected.has(e.target + ".md")
    ) {
      conflictingEdges.push({ source: e.source, target: e.target });
      unresolved.push(`材料冲突，需确认适用版本：${e.source}、${e.target}`);
    }
  const uncompiled = [...inputs].filter((id) => !knownSources.has(id));
  if (!candidates.length)
    unresolved.push("没有找到可关联的知识文档，请先编译原始资料或指定入口文档");
  const order = { selected: 0, query: 1, identifier: 2, linked: 3 };
  candidates.sort(
    (a, b) => order[a.match] - order[b.match] || a.page.localeCompare(b.page),
  );

  const allRepoSignals = (repoFiles ?? []).map((file) =>
    extractSignalsFromText(
      repoFileResource(file),
      file.path,
      file.text,
      request.environment,
      file,
    ),
  );

  const seedTopics = new Set(
    matchedPageSignals.flatMap((s) => s.mqConsumers.map((m) => m.topic)),
  );
  const seedRoutes = new Set(
    matchedPageSignals.flatMap((s) =>
      s.registrations.flatMap((r) => {
        const m = /(\/[\w{}:./-]+)/u.exec(r.target);
        return m?.[1] ? [r.target, m[1]] : [r.target];
      }),
    ),
  );
  const seedControlKeys = new Set(
    matchedPageSignals.flatMap((s) => s.detectedControls.map((c) => c.key)),
  );
  const seedCallSymbols = new Set<string>([
    ...symbols,
    ...matchedPageSignals.flatMap((s) => [
      ...s.definedSymbols,
      ...s.callChains.map((c) => c.symbol),
      ...s.compensations.map((c) => c.symbol),
    ]),
  ]);

  const candidateResourceKeys = new Set(
    candidates.flatMap((c) => (c.resource ? [sourceKey(c.resource)] : [])),
  );
  const matchedRepoIndices = new Set<number>();
  allRepoSignals.forEach((sig, idx) => {
    const file = sig.file!;
    const resKey = sourceKey(sig.resource);
    const matchesCandidateFile =
      candidateResourceKeys.has(resKey) ||
      candidateResourceKeys.has(`repo://${file.path.replace(/^\/+/u, "")}`) ||
      [...candidateResourceKeys].some((k) =>
        k.endsWith("/" + file.path.replace(/^\/+/u, "")),
      );
    const matchesText =
      hits(`${file.path}\n${file.text}`) ||
      [...seedCallSymbols].some(
        (sym) =>
          sym.length >= 3 && (sig.ids.has(sym) || file.text.includes(sym)),
      ) ||
      sig.mqConsumers.some((m) => seedTopics.has(m.topic)) ||
      sig.detectedControls.some((c) => seedControlKeys.has(c.key)) ||
      sig.registrations.some((r) => seedRoutes.has(r.target));
    if (matchesCandidateFile || matchesText) matchedRepoIndices.add(idx);
  });

  if (!matchedRepoIndices.size && tokens.length >= 2) {
    let bestScore = 0;
    const scored: Array<[number, number]> = [];
    allRepoSignals.forEach((sig, idx) => {
      const file = sig.file;
      if (!file) return;
      const sc = scenarioTermScore(
        tokens,
        normalize(file.path),
        normalize(file.text),
      );
      if (sc > 0) {
        scored.push([idx, sc]);
        if (sc > bestScore) bestScore = sc;
      }
    });
    if (bestScore > 0)
      for (const [idx, sc] of scored)
        if (sc === bestScore) matchedRepoIndices.add(idx);
  }

  if (!matchedRepoIndices.size && inputs.size) {
    allRepoSignals.forEach((sig, idx) => {
      if (sig.file && inputs.has(sig.file.sourceId))
        matchedRepoIndices.add(idx);
    });
  }

  for (let hop = 0; hop < 2; hop++) {
    const activeTopics = new Set(seedTopics);
    const activeRoutes = new Set(seedRoutes);
    const activeControls = new Set(seedControlKeys);
    const activeSymbols = new Set<string>(request.symbols ?? []);

    for (const idx of matchedRepoIndices) {
      const sig = allRepoSignals[idx]!;
      for (const m of sig.mqConsumers) activeTopics.add(m.topic);
      for (const r of sig.registrations) {
        activeRoutes.add(r.target);
        const routePath = /(\/[\w{}:./-]+)/u.exec(r.target)?.[1];
        if (routePath) activeRoutes.add(routePath);
      }
      for (const c of sig.detectedControls) activeControls.add(c.key);
      for (const sym of sig.definedSymbols)
        if (sym.length >= 4 && !IGNORED_CALLEES.has(sym))
          activeSymbols.add(sym);
      for (const call of sig.callChains)
        if (call.symbol.length >= 4 && !IGNORED_CALLEES.has(call.symbol))
          activeSymbols.add(call.symbol);
      for (const comp of sig.compensations)
        if (comp.symbol.length >= 4) activeSymbols.add(comp.symbol);
    }

    let added = false;
    allRepoSignals.forEach((sig, idx) => {
      if (matchedRepoIndices.has(idx)) return;
      const file = sig.file!;
      const hitTopic = sig.mqConsumers.some((m) => activeTopics.has(m.topic));
      const hitControl =
        sig.detectedControls.some((c) => activeControls.has(c.key)) ||
        [...activeControls].some((k) => k.length >= 4 && file.text.includes(k));
      const hitRoute = [...activeRoutes].some(
        (r) => r.startsWith("/") && file.text.includes(r),
      );
      const hitSymbol =
        sig.definedSymbols.some((s) => activeSymbols.has(s)) ||
        sig.callChains.some((c) => activeSymbols.has(c.symbol)) ||
        sig.compensations.some((c) => activeSymbols.has(c.symbol)) ||
        [...activeSymbols].some((s) => sig.ids.has(s));
      if (hitTopic || hitControl || hitRoute || hitSymbol) {
        matchedRepoIndices.add(idx);
        added = true;
      }
    });
    if (!added) break;
  }

  const relevantRepoSignals = [...matchedRepoIndices]
    .sort((a, b) => a - b)
    .map((idx) => allRepoSignals[idx]!);
  const combinedSignals = [...matchedPageSignals, ...relevantRepoSignals];

  const callChains = dedupBy(
    combinedSignals.flatMap((s) => s.callChains),
    (c) => `${c.from}|${c.to}|${c.symbol}|${c.resource ?? ""}`,
  ).slice(0, 80);

  const mqConsumers = dedupBy(
    combinedSignals.flatMap((s) => s.mqConsumers),
    (m) => `${m.role}|${m.topic}|${m.handler}|${m.resource ?? ""}`,
  );

  const registrations = dedupBy(
    combinedSignals.flatMap((s) => s.registrations),
    (r) => `${r.kind}|${r.target}|${r.resource ?? ""}`,
  );

  const compensations = dedupBy(
    combinedSignals.flatMap((s) => s.compensations),
    (c) => `${c.kind}|${c.symbol}|${c.resource ?? ""}`,
  );

  const detectedControls = dedupControls(
    combinedSignals.flatMap((s) => s.detectedControls),
  );

  const reverseTargetSymbols = new Set<string>([
    ...(request.symbols ?? []),
    ...combinedSignals.flatMap((s) => s.definedSymbols),
    ...registrations.flatMap((r) =>
      /^[A-Za-z_][\w]*$/u.test(r.target) ? [r.target] : [],
    ),
  ]);
  const reverseTargetRoutes = new Set<string>(
    registrations.flatMap((r) => {
      const m = /(\/[\w{}:./-]+)/u.exec(r.target);
      return m?.[1] ? [m[1]] : [];
    }),
  );
  const registrationLineSet = new Set(
    registrations.map((r) => `${r.resource ?? ""}:${r.line ?? 0}`),
  );
  const reverseCallers = findReverseCallers(
    allRepoSignals,
    reverseTargetSymbols,
    reverseTargetRoutes,
    registrationLineSet,
  );

  const repoBaselines = dedupBy(
    [
      ...(request.repoBaselines ?? []),
      ...relevantRepoSignals.flatMap((sig): ScenarioRepoBaseline[] => {
        const f = sig.file;
        if (!f?.repository || !f.commitSha) return [];
        return [
          {
            repository: f.repository.trim().replace(/\/+$/u, "").slice(0, 1000),
            sourceId: f.sourceId,
            ...(f.branch ? { branch: f.branch.slice(0, 200) } : {}),
            commitSha: f.commitSha,
            ...(request.environment
              ? { environment: request.environment.slice(0, 120) }
              : {}),
          },
        ];
      }),
    ],
    (b) =>
      `${b.repository}|${b.branch ?? ""}|${b.commitSha}|${b.configUnit ?? ""}`,
  );

  const escalationCandidates: ScenarioEscalationCandidate[] = dedupBy(
    [
      ...uncompiled.map((id): ScenarioEscalationCandidate => ({
        kind: "uncompiled_source",
        question: `原始资料 ${id} 尚未编译为 OKF 文档，缺少可核验知识页`,
        evidenceRef: id,
        blocking: true,
      })),
      ...conflictingEdges.map((edge): ScenarioEscalationCandidate => ({
        kind: "conflicting_docs",
        question: `材料冲突，需确认适用版本：${edge.source}、${edge.target}`,
        evidenceRef: `${edge.source}.md`,
        blocking: true,
      })),
      ...unresolved
        .filter((msg) => !msg.startsWith("材料冲突，需确认适用版本："))
        .map((msg): ScenarioEscalationCandidate => ({
          kind: "unresolved_evidence",
          question: msg,
          blocking: true,
        })),
      ...mqConsumers
        .filter((m) => {
          if (m.role !== "consumer" || !m.resource) return false;
          const resKey = sourceKey(m.resource);
          return (
            relevantRepoSignals.some((s) => s.resource === m.resource) &&
            !candidateResourceKeys.has(resKey) &&
            ![...candidateResourceKeys].some(
              (k) =>
                resKey.endsWith("/" + k.replace(/^repo:\/\//u, "")) ||
                k === resKey,
            )
          );
        })
        .map((m): ScenarioEscalationCandidate => ({
          kind: "unregistered_consumer",
          question: `发现未登记的异步消费者 ${m.handler}（订阅主题 ${m.topic}），请核验是否纳入场景主/异步链路`,
          evidenceRef: withLine(m.resource!, m.line),
          blocking: true,
        })),
      ...(!compensations.length &&
      !candidates.some((c) => c.kind === "exception") &&
      (mqConsumers.length > 0 ||
        candidates.some((c) => c.kind === "data" || c.kind === "api"))
        ? [
            {
              kind: "missing_compensation",
              question:
                "未识别到明确的失败重试、对账或异常补偿机制，请补充确认",
              blocking: false,
            },
          ]
        : []),
      ...(detectedControls.length > 0 &&
      (!request.environment ||
        detectedControls.some(
          (c) =>
            !c.environments.length ||
            (c.environments.length === 1 && c.environments[0] === "default"),
        ))
        ? [
            {
              kind: "ambiguous_control",
              question:
                "检测到运行时开关/灰度配置但缺少明确生效环境，请确认生产与灰度环境规则",
              evidenceRef: detectedControls[0]?.resource,
              blocking: false,
            },
          ]
        : []),
    ],
    (e) => `${e.kind}|${e.question}`,
  );

  const synthesized = synthesizeDeterministicScenario({
    query,
    title: request.title,
    environment: request.environment,
    candidates,
    relations,
    callChains,
    reverseCallers,
    mqConsumers,
    registrations,
    compensations,
    detectedControls,
    repoBaselines,
    escalationCandidates,
  });

  return {
    candidates,
    relations,
    unresolved,
    uncompiled,
    callChains,
    reverseCallers,
    mqConsumers,
    registrations,
    compensations,
    detectedControls,
    escalationCandidates,
    repoBaselines,
    chains: synthesized.chains,
    controls: synthesized.controls,
    claimBindings: synthesized.claimBindings,
    draftBody: synthesized.draftBody,
  };
}
