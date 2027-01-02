import path from "node:path";
import type { HttpAppAssemblyDeps } from "../apps/server/src/app.ts";

const ROOT = path.resolve(import.meta.dir, "..");
const WORKSPACE_SRC_MAP: Record<string, string> = {
  "@okf-kb/shared": path.join(ROOT, "packages/shared/src/index.ts"),
  "@okf-kb/shared/contract": path.join(
    ROOT,
    "packages/shared/src/contract/index.ts",
  ),
  "@okf-kb/shared/okf": path.join(ROOT, "packages/shared/src/okf.ts"),
  "@okf-kb/shared/markdown": path.join(ROOT, "packages/shared/src/markdown.ts"),
  "@okf-kb/okf-core": path.join(ROOT, "packages/okf-core/src/index.ts"),
  "@okf-kb/agent-runtime": path.join(
    ROOT,
    "packages/agent-runtime/src/index.ts",
  ),
};
const HTTP_METHODS = [
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "trace",
] as const;
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const NON_BODY_V1_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const BODYLESS_MUTATION_ROUTES = new Set([
  "POST /api/v1/auth/logout",
  "POST /api/v1/auth/logout-all",
  "POST /api/v1/kbs/{kbId}/sources/{sourceId}/sync",
  "POST /api/v1/kbs/{kbId}/reindex",
  "POST /api/v1/kbs/{kbId}/proposals/{proposalId}/rebase",
  "POST /api/v1/kbs/{kbId}/sync-connections/{connId}/test",
]);
const BODYLESS_RESPONSE_KEYS = new Set(["POST /mcp 202", "DELETE /mcp 200"]);
const TIMEOUT_EXEMPT_V1_ROUTES = new Set([
  "POST /api/v1/ask",
  "POST /api/v1/chat",
]);
const EXPECTED_MULTI_HANDLER_COUNTS = new Map<string, number>([
  ["ALL /mcp", 4],
  ["POST /api/v1/auth/setup", 2],
  ["POST /api/v1/auth/login", 2],
  ["POST /api/v1/auth/register", 2],
  ["POST /api/v1/auth/invitations/{token}/accept", 2],
]);
const EXPECTED_WILDCARD_MIDDLEWARE_COUNTS = new Map<string, number>([
  ["/*", 4],
  ["/api/v1/*", 5],
]);
const EXPECTED_PUBLIC_ORPC_ROUTES = new Set([
  "GET /api/v1/auth/status",
  "POST /api/v1/auth/setup",
  "POST /api/v1/auth/login",
  "POST /api/v1/auth/register",
  "GET /api/v1/auth/invitations/{token}",
  "POST /api/v1/auth/invitations/{token}/accept",
]);
const EXPECTED_PUBLIC_V1_ROUTES = new Set([
  ...EXPECTED_PUBLIC_ORPC_ROUTES,
  "POST /api/v1/webhooks/sync/{connId}",
]);
const EXPECTED_PUBLIC_AUTH_RATE_LIMITED_ROUTES = new Set([
  "POST /api/v1/auth/setup",
  "POST /api/v1/auth/login",
  "POST /api/v1/auth/register",
  "POST /api/v1/auth/invitations/{token}/accept",
]);
const EXPECTED_V1_WILDCARD_MIDDLEWARE_CHAIN = [
  "bodySize",
  "timeout",
  "rateLimit",
  "auth",
  "idempotency",
] as const;
const MIDDLEWARE_KIND_SYMBOL = Symbol.for("okf.middleware.kind");
const HIDDEN_ROUTER_CONTRACT_SYMBOL = Symbol.for("ORPC_HIDDEN_ROUTER_CONTRACT");
const STANDARD_ERROR_REF = "#/components/schemas/StandardErrorEnvelope";
const MCP_JSONRPC_ERROR_REF = "#/components/schemas/McpJsonRpcErrorResponse";
const SCHEMA_REF_PREFIX = "#/components/schemas/";

const EXPECTED_NON_200_SUCCESS_STATUSES: Readonly<
  Record<string, readonly string[]>
> = {
  "POST /api/v1/auth/setup": ["201"],
  "POST /api/v1/auth/register": ["201"],
  "POST /api/v1/workspaces": ["201"],
  "POST /api/v1/workspaces/{wsId}/invitations": ["201"],
  "POST /api/v1/workspaces/{wsId}/members": ["201"],
  "POST /api/v1/workspaces/{wsId}/api-keys": ["201"],
  "POST /api/v1/workspaces/{wsId}/kbs": ["201"],
  "POST /api/v1/kbs/{kbId}/facts/sweep": ["200", "201"],
  "POST /api/v1/kbs/{kbId}/proposals": ["201"],
  "POST /api/v1/kbs/{kbId}/sources": ["201"],
  "POST /api/v1/kbs/{kbId}/compile": ["202"],
  "POST /api/v1/kbs/{kbId}/requests": ["201"],
  "POST /api/v1/kbs/{kbId}/faqs": ["201"],
  "POST /api/v1/kbs/{kbId}/faqs/from-feedback": ["201"],
  "POST /api/v1/kbs/{kbId}/ledgers": ["201"],
  "POST /api/v1/workspaces/{wsId}/chat/sessions": ["201"],
  "POST /api/v1/workspaces/{wsId}/chat/sessions/import": ["201"],
  "POST /api/v1/chat/sessions/{sessionId}/share": ["201"],
  "POST /api/v1/chat/messages/{messageId}/feedback": ["201"],
  "POST /api/v1/kbs/{kbId}/sync-connections": ["201"],
  "POST /api/v1/workspaces/{wsId}/sync/provision": ["200", "202"],
  "POST /api/v1/webhooks/sync/{connId}": ["200", "202"],
  "POST /mcp": ["200", "202"],
};

const IDEMPOTENT_POST_ROUTES = new Set([
  "POST /api/v1/workspaces",
  "POST /api/v1/workspaces/{wsId}/kbs",
  "POST /api/v1/kbs/{kbId}/sources",
  "POST /api/v1/kbs/{kbId}/compile",
  "POST /api/v1/kbs/{kbId}/sync-connections",
]);

const CONDITIONAL_GET_ROUTES = new Set([
  "GET /api/v1/kbs/{kbId}/pages",
  "GET /api/v1/kbs/{kbId}/graph",
  "GET /api/v1/kbs/{kbId}/lint",
  "GET /api/v1/kbs/{kbId}/pages/content",
  "GET /api/v1/kbs/{kbId}/export/okf",
]);

const UPSTREAM_502_ROUTES = new Set([
  "POST /api/v1/kbs/{kbId}/sources",
  "POST /api/v1/kbs/{kbId}/sources/{sourceId}/sync",
  "POST /api/v1/kbs/{kbId}/sync-connections/test",
  "POST /api/v1/kbs/{kbId}/sync-connections/browse",
  "POST /api/v1/kbs/{kbId}/sync-connections/{connId}/test",
  "POST /api/v1/kbs/{kbId}/sync-connections/{connId}/browse",
  "POST /api/v1/kbs/{kbId}/sync-connections/{connId}/run",
  "POST /api/v1/workspaces/{wsId}/sync/provision",
  "POST /api/v1/ask",
  "POST /api/v1/chat",
  "POST /api/v1/webhooks/sync/{connId}",
]);

interface RequiredRequestHeaderCheck {
  name: string;
  required?: boolean;
}

interface RequiredStatusCheck {
  status: string;
  bodyless?: boolean;
  mediaTypes?: readonly string[];
  headers?: readonly string[];
  requiredRef?: string;
  requiredUnionRefs?: readonly string[];
}

interface RequiredOperationRule {
  onlyWhenMetricsEnabled?: boolean;
  requiredRequestMediaTypes?: readonly string[];
  requiredRequestHeaders?: readonly RequiredRequestHeaderCheck[];
  forbiddenRequestHeaders?: readonly string[];
  forbiddenStatuses?: readonly string[];
  required: readonly RequiredStatusCheck[];
}

const REQUIRED_OPERATION_RULES: Readonly<
  Record<string, RequiredOperationRule>
> = {
  "GET /health/ready": {
    required: [
      { status: "200", mediaTypes: ["application/json"] },
      { status: "503", mediaTypes: ["application/json"] },
    ],
  },
  "GET /metrics": {
    onlyWhenMetricsEnabled: true,
    required: [
      { status: "200", mediaTypes: ["text/plain"] },
      { status: "401", requiredRef: STANDARD_ERROR_REF },
    ],
  },
  "POST /api/v1/kbs/{kbId}/sources": {
    requiredRequestMediaTypes: ["application/json", "multipart/form-data"],
    required: [{ status: "201", mediaTypes: ["application/json"] }],
  },
  "POST /api/v1/ask": {
    required: [
      { status: "200", mediaTypes: ["application/json", "text/event-stream"] },
    ],
  },
  "POST /api/v1/chat": {
    required: [{ status: "200", mediaTypes: ["text/event-stream"] }],
  },
  "GET /api/v1/kbs/{kbId}/export/viz": {
    forbiddenStatuses: ["304"],
    forbiddenRequestHeaders: ["If-None-Match"],
    required: [{ status: "200", mediaTypes: ["text/html"] }],
  },
  "PUT /api/v1/kbs/{kbId}/pages/content": {
    requiredRequestHeaders: [{ name: "If-Match" }],
    required: [
      { status: "200", headers: ["ETag"] },
      { status: "412", requiredRef: STANDARD_ERROR_REF },
    ],
  },
  "POST /mcp": {
    requiredRequestHeaders: [{ name: "Accept", required: true }],
    required: [
      { status: "200", mediaTypes: ["application/json", "text/event-stream"] },
      { status: "202", bodyless: true },
      {
        status: "400",
        requiredUnionRefs: [STANDARD_ERROR_REF, MCP_JSONRPC_ERROR_REF],
      },
      { status: "404", requiredRef: STANDARD_ERROR_REF },
      { status: "406", requiredRef: MCP_JSONRPC_ERROR_REF },
      {
        status: "413",
        requiredUnionRefs: [STANDARD_ERROR_REF, MCP_JSONRPC_ERROR_REF],
      },
      { status: "415", requiredRef: MCP_JSONRPC_ERROR_REF },
    ],
  },
  "GET /mcp": {
    requiredRequestHeaders: [{ name: "Accept", required: true }],
    required: [
      { status: "200", mediaTypes: ["text/event-stream"] },
      {
        status: "400",
        requiredUnionRefs: [STANDARD_ERROR_REF, MCP_JSONRPC_ERROR_REF],
      },
      { status: "404", requiredRef: STANDARD_ERROR_REF },
      { status: "406", requiredRef: MCP_JSONRPC_ERROR_REF },
    ],
  },
  "DELETE /mcp": {
    required: [
      { status: "200", bodyless: true },
      {
        status: "400",
        requiredUnionRefs: [STANDARD_ERROR_REF, MCP_JSONRPC_ERROR_REF],
      },
      { status: "404", requiredRef: STANDARD_ERROR_REF },
      {
        status: "413",
        requiredUnionRefs: [STANDARD_ERROR_REF, MCP_JSONRPC_ERROR_REF],
      },
    ],
  },
};
const WORKSPACE_DIST_RE = /[\\/]packages[\\/][^\\/]+[\\/]dist[\\/]/u;
const EXPECTED_ORPC_COUNT = 144;
const EXPECTED_PUBLIC_ORPC_COUNT = 6;
const EXPECTED_PROTECTED_ORPC_COUNT = 138;
const EXPECTED_PUBLIC_V1_COUNT = 7;
const EXPECTED_PROTECTED_V1_COUNT = 145;
const EXPECTED_CACHED_COUNT = 3;
const EXPECTED_CLIENT_COUNT = 147;
const EXPECTED_NATIVE_VERSIONED_COUNT = 8;
const EXPECTED_NON_CACHED_NATIVE_VERSIONED_COUNT = 5;
const EXPECTED_VERSIONED_TOTAL = 152;
const EXPECTED_TOTAL_WITH_METRICS = 162;
const EXPECTED_TOTAL_WITHOUT_METRICS = 161;
const RADIX_RE =
  /(?:from|import|require\s*\()\s*["']((?:@radix-ui|radix-ui)(?:\/[^"']*)?)["']/gu;
const SERVER_RE =
  /(?:from|import|require\s*\()\s*["']([^"']*(?:@okf-kb\/server|apps\/server)[^"']*)["']/gu;
const SQL_DDL_RE =
  /\b(CREATE\s+TABLE|DROP\s+TABLE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:(?:"?public"?\.)?["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?)/giu;
const STR_RE = /"([^"]+)"|'([^']+)'/gu;
const ENV_RE = /^\s*(?:#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/u;
const ENV_ALLOW = new Set(
  "NODE_ENV HOST ALLOW_LOCAL_GIT_PATHS ALLOWED_LOCAL_GIT_ROOTS WORKER_HEALTH_PORT WORKER_POLL_MS SHUTDOWN_TIMEOUT_MS CREDENTIAL_ENCRYPTION_KEY CONNECTOR_PLUGIN_MODULES BOOTSTRAP_ADMIN_EMAIL BOOTSTRAP_ADMIN_PASSWORD OKF_API_URL AUTH_REGISTRATION_MODE ALLOW_USER_WORKSPACE_CREATE SESSION_TTL_SEC CLI_SESSION_TTL_SEC COOKIE_SECURE COOKIE_SAME_SITE DEV_API_KEY".split(
    " ",
  ),
);

const read = (rel: string) => Bun.file(path.join(ROOT, rel)).text();

async function glob(pat: string): Promise<string[]> {
  const out: string[] = [];
  for await (const e of new Bun.Glob(pat).scan({ cwd: ROOT })) out.push(e);
  return out.sort();
}

function parity(
  name: string,
  a: Set<string>,
  b: Set<string>,
  la: string,
  lb: string,
  noun: string,
) {
  const dA = [...a].filter((x) => !b.has(x)).sort();
  const dB = [...b].filter((x) => !a.has(x)).sort();
  return {
    name,
    detail: `${a.size} ${la} ${noun} == ${b.size} ${lb} ${noun}`,
    errors: [
      ...(!a.size ? [`no ${noun} parsed from ${la}`] : []),
      ...(!b.size ? [`no ${noun} parsed from ${lb}`] : []),
      ...(dA.length ? [`${noun} only in ${la}: ${dA.join(", ")}`] : []),
      ...(dB.length ? [`${noun} only in ${lb}: ${dB.join(", ")}`] : []),
    ],
  };
}

function envKeys(src: string): Set<string> {
  const m = /\bconst\s+EnvSchema\s*=\s*z\s*\.object\s*\(\s*\{/u.exec(src);
  const keys = new Set<string>();
  if (!m) return keys;
  let depth = 0,
    q = "",
    esc = false,
    bol = false;
  for (let i = m.index + m[0].length - 1; i < src.length; i += 1) {
    const c = src[i]!;
    if (q) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === q) q = "";
    } else if (c === '"' || c === "'" || c === "`") [q, bol] = [c, false];
    else if (c === "{") [depth, bol] = [depth + 1, false];
    else if (c === "}") {
      [depth, bol] = [depth - 1, false];
      if (!depth) break;
    } else if (c === "\n") bol = true;
    else if (depth === 1 && bol && !/\s/u.test(c)) {
      const k = /^([A-Z][A-Z0-9_]*)\s*:/u.exec(src.slice(i))?.[1];
      if (k) keys.add(k);
      bol = false;
    }
  }
  return keys;
}

async function tables(pat: string): Promise<Set<string>> {
  const set = new Set<string>();
  for (const fp of await glob(pat)) {
    const sql = (await read(fp))
      .replace(/\/\*[\s\S]*?\*\//gu, " ")
      .replace(/--[^\n]*/gu, " ");
    for (const m of sql.matchAll(SQL_DDL_RE)) {
      const act = (m[1] ?? "").toUpperCase();
      const tbl = (m[2] ?? "").toLowerCase();
      if (!tbl) continue;
      if (act.startsWith("CREATE")) set.add(tbl);
      else if (act.startsWith("DROP")) set.delete(tbl);
    }
  }
  return set;
}

type JsonRecord = Record<string, unknown>;

interface OpenApiMetaLike {
  method?: string;
  path?: string;
  prefix?: string;
  operationId?: string;
  successStatus?: number;
  outputStructure?: string;
}

interface ContractEntry {
  segs: string;
  key: string;
  method: string;
  routePath: string;
  operationId: string;
  declaredStatuses: string[];
}

export interface LiveRouteLike {
  method: string;
  path: string;
  handler: { length: number };
}

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNullOnlySchema = (schema: unknown): boolean =>
  isRecord(schema) &&
  (schema.type === "null" ||
    (Array.isArray(schema.type) &&
      schema.type.length === 1 &&
      schema.type[0] === "null"));

export function isConcreteSchema(
  schema: unknown,
  componentsSchemas: JsonRecord,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (!isRecord(schema)) return false;
  if (typeof schema.$ref === "string") {
    if (!schema.$ref.startsWith(SCHEMA_REF_PREFIX)) return false;
    const name = schema.$ref.slice(SCHEMA_REF_PREFIX.length);
    if (!Object.hasOwn(componentsSchemas, name)) return false;
    if (seen.has(name)) return true;
    const next = new Set(seen);
    next.add(name);
    return isConcreteSchema(componentsSchemas[name], componentsSchemas, next);
  }
  for (const combinator of ["oneOf", "anyOf"] as const) {
    const branches = schema[combinator];
    if (Array.isArray(branches) && branches.length > 0) {
      const nonNull = branches.filter((item) => !isNullOnlySchema(item));
      return (
        nonNull.length > 0 &&
        nonNull.every((item) => isConcreteSchema(item, componentsSchemas, seen))
      );
    }
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    return schema.allOf.some((item) =>
      isConcreteSchema(item, componentsSchemas, seen),
    );
  }
  if (
    (Array.isArray(schema.enum) && schema.enum.length > 0) ||
    "const" in schema ||
    "not" in schema
  ) {
    return true;
  }
  if (
    schema.additionalProperties !== undefined &&
    schema.additionalProperties !== false
  ) {
    return true;
  }
  if (
    isRecord(schema.patternProperties) &&
    Object.keys(schema.patternProperties).length > 0
  ) {
    return true;
  }
  const types = Array.isArray(schema.type)
    ? schema.type.filter((item): item is string => typeof item === "string")
    : typeof schema.type === "string"
      ? [schema.type]
      : [];
  const nonNullTypes = types.filter((item) => item !== "null");
  if (
    nonNullTypes.includes("array") ||
    "items" in schema ||
    "prefixItems" in schema
  ) {
    if (Array.isArray(schema.prefixItems) && schema.prefixItems.length > 0) {
      if (
        !schema.prefixItems.every((item) =>
          isConcreteSchema(item, componentsSchemas, seen),
        )
      ) {
        return false;
      }
      if (
        "items" in schema &&
        schema.items !== false &&
        !isConcreteSchema(schema.items, componentsSchemas, seen)
      ) {
        return false;
      }
      return true;
    }
    return (
      "items" in schema &&
      isConcreteSchema(schema.items, componentsSchemas, seen)
    );
  }
  if (isRecord(schema.properties)) {
    return Object.keys(schema.properties).length > 0;
  }
  if (nonNullTypes.length > 0) {
    if (nonNullTypes.length === 1 && nonNullTypes[0] === "object") return false;
    return true;
  }
  return false;
}

function flattenJsonUnion(
  schema: unknown,
  defs: JsonRecord | undefined,
  seen: ReadonlySet<string> = new Set(),
): JsonRecord[] {
  let current = schema;
  let nextSeen = seen;
  while (
    isRecord(current) &&
    typeof current.$ref === "string" &&
    current.$ref.startsWith("#/$defs/")
  ) {
    const defName = current.$ref
      .slice("#/$defs/".length)
      .split("/")
      .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"))
      .join("/");
    if (!defs || !Object.hasOwn(defs, defName) || nextSeen.has(defName)) {
      break;
    }
    const updatedSeen = new Set(nextSeen);
    updatedSeen.add(defName);
    nextSeen = updatedSeen;
    current = defs[defName];
  }
  if (!isRecord(current)) return [];
  for (const combinator of ["anyOf", "oneOf"] as const) {
    const branches = current[combinator];
    if (Array.isArray(branches) && branches.length > 0) {
      return branches.flatMap((branch) =>
        flattenJsonUnion(branch, defs, nextSeen),
      );
    }
  }
  return [current];
}

export function extractDetailedOutputStatuses(
  outputSchemas: readonly unknown[],
  convertOutput: (schema: unknown) => [unknown, boolean],
): string[] {
  if (outputSchemas.length === 0) return [];
  const statuses = new Set<string>();
  for (const rawSchema of outputSchemas) {
    const [jsonSchema] = convertOutput(rawSchema);
    if (!isRecord(jsonSchema)) return [];
    const defs = isRecord(jsonSchema.$defs) ? jsonSchema.$defs : undefined;
    const members = flattenJsonUnion(jsonSchema, defs);
    if (members.length === 0) return [];
    for (const member of members) {
      const props = isRecord(member.properties) ? member.properties : undefined;
      const required = Array.isArray(member.required) ? member.required : [];
      if (
        !props ||
        !Object.hasOwn(props, "status") ||
        !required.includes("status")
      ) {
        return [];
      }
      const statusBranches = flattenJsonUnion(props.status, defs);
      if (statusBranches.length === 0) return [];
      for (const branch of statusBranches) {
        const values =
          branch.const !== undefined
            ? [branch.const]
            : Array.isArray(branch.enum)
              ? branch.enum
              : undefined;
        if (!values || values.length === 0) return [];
        for (const value of values) {
          if (
            typeof value !== "number" ||
            !Number.isInteger(value) ||
            value < 100 ||
            value >= 400
          ) {
            return [];
          }
          statuses.add(String(value));
        }
      }
    }
  }
  return [...statuses].sort();
}

function collectUnionRefs(schema: unknown, out: Set<string>): void {
  if (!isRecord(schema)) return;
  if (typeof schema.$ref === "string") {
    out.add(schema.$ref);
    return;
  }
  for (const combinator of ["anyOf", "oneOf"] as const) {
    const branches = schema[combinator];
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        collectUnionRefs(branch, out);
      }
    }
  }
}

function findHeaderParam(
  params: readonly unknown[],
  headerName: string,
): JsonRecord | undefined {
  const target = headerName.toLowerCase();
  return params.find(
    (p): p is JsonRecord =>
      isRecord(p) &&
      p.in === "header" &&
      typeof p.name === "string" &&
      p.name.toLowerCase() === target,
  );
}

function findResponseHeader(
  resp: JsonRecord,
  headerName: string,
): JsonRecord | undefined {
  const respHeaders = isRecord(resp.headers) ? resp.headers : undefined;
  if (!respHeaders) return undefined;
  const target = headerName.toLowerCase();
  const matchedKey = Object.keys(respHeaders).find(
    (k) => k.toLowerCase() === target,
  );
  const raw = matchedKey ? respHeaders[matchedKey] : undefined;
  return isRecord(raw) ? raw : undefined;
}

const noop = () => undefined;

function stubService<T extends object>(): T {
  return new Proxy({} as T, {
    get: (_target, prop) => (typeof prop === "string" ? noop : undefined),
  });
}

function joinHttpPath(prefix: string | undefined, routePath: string): string {
  const raw = prefix ? `${prefix}/${routePath}` : routePath;
  return `/${raw.replace(/^\/+/u, "").replace(/\/+/gu, "/")}`;
}

function getMiddlewareKind(handler: unknown): string | undefined {
  if (typeof handler !== "function") return undefined;
  const kind = (handler as { [MIDDLEWARE_KIND_SYMBOL]?: unknown })[
    MIDDLEWARE_KIND_SYMBOL
  ];
  return typeof kind === "string" ? kind : undefined;
}

function getHiddenRouterContract(router: unknown): unknown {
  if (
    (typeof router !== "object" || router === null) &&
    typeof router !== "function"
  ) {
    return undefined;
  }
  return (router as Record<PropertyKey, unknown>)[
    HIDDEN_ROUTER_CONTRACT_SYMBOL
  ];
}

export function validateLiveRoutes(
  routes: readonly LiveRouteLike[],
  modeLabel: string,
  opts?: {
    isOrpcMountHandler?: (handler: unknown) => boolean;
    expectedOrpcOps?: ReadonlySet<string>;
    expectedHonoV1Ops?: ReadonlySet<string>;
    expectedPublicV1Ops?: ReadonlySet<string>;
    expectedProtectedV1Ops?: ReadonlySet<string>;
  },
): {
  liveSet: Set<string>;
  liveOrpcOps: Set<string>;
  liveHonoOps: Set<string>;
  errors: string[];
} {
  const isOrpcMountHandler = opts?.isOrpcMountHandler;
  const errors: string[] = [];
  const wildcardCounts = new Map<string, number>();
  const v1Wildcards: Array<{ index: number; kind: string | undefined }> = [];
  const groupedLive = new Map<
    string,
    {
      method: string;
      routePath: string;
      registrations: number;
      terminals: number;
      orpcTerminals: number;
      honoTerminals: number;
      handlers: Array<{
        index: number;
        kind: string | undefined;
        isOrpc: boolean;
        isTerminal: boolean;
      }>;
    }
  >();
  for (let routeIndex = 0; routeIndex < routes.length; routeIndex += 1) {
    const route = routes[routeIndex]!;
    const method = route.method.toUpperCase();
    const isOrpc = isOrpcMountHandler
      ? isOrpcMountHandler(route.handler)
      : false;
    const isTerminal = route.handler.length < 2;
    const kind = getMiddlewareKind(route.handler);
    if (route.path.includes("*")) {
      if (method !== "ALL") {
        errors.push(
          `${modeLabel}: forbidden non-ALL wildcard route ${method} ${route.path}`,
        );
      } else if (!EXPECTED_WILDCARD_MIDDLEWARE_COUNTS.has(route.path)) {
        errors.push(
          `${modeLabel}: unexpected wildcard route ${method} ${route.path}`,
        );
      } else {
        wildcardCounts.set(
          route.path,
          (wildcardCounts.get(route.path) ?? 0) + 1,
        );
        if (route.path === "/api/v1/*") {
          v1Wildcards.push({ index: routeIndex, kind });
        }
      }
      if (isTerminal) {
        errors.push(
          `${modeLabel}: wildcard route ${method} ${route.path} must be middleware, not a terminal handler`,
        );
      }
      if (isOrpc) {
        errors.push(
          `${modeLabel}: wildcard route ${method} ${route.path} must not be an oRPC mount handler`,
        );
      }
      continue;
    }
    const routePath = route.path.replace(/:([A-Za-z0-9_]+)/gu, "{$1}");
    const key = `${method} ${routePath}`;
    if (isOrpc && !isTerminal) {
      errors.push(
        `${modeLabel}: oRPC mount handler on ${key} must be terminal`,
      );
    }
    const cur = groupedLive.get(key) ?? {
      method,
      routePath,
      registrations: 0,
      terminals: 0,
      orpcTerminals: 0,
      honoTerminals: 0,
      handlers: [],
    };
    cur.registrations += 1;
    cur.handlers.push({ index: routeIndex, kind, isOrpc, isTerminal });
    if (isTerminal) {
      cur.terminals += 1;
      if (isOrpc) cur.orpcTerminals += 1;
      else cur.honoTerminals += 1;
    }
    groupedLive.set(key, cur);
  }

  for (const [
    wildcardPath,
    expectedCount,
  ] of EXPECTED_WILDCARD_MIDDLEWARE_COUNTS.entries()) {
    const actualCount = wildcardCounts.get(wildcardPath) ?? 0;
    if (actualCount !== expectedCount) {
      errors.push(
        `${modeLabel}: wildcard middleware route ALL ${wildcardPath} has ${actualCount} registrations, expected ${expectedCount}`,
      );
    }
  }

  const actualV1Chain = v1Wildcards.map((w) => w.kind ?? "<untagged>");
  if (
    actualV1Chain.length !== EXPECTED_V1_WILDCARD_MIDDLEWARE_CHAIN.length ||
    EXPECTED_V1_WILDCARD_MIDDLEWARE_CHAIN.some(
      (expectedKind, idx) => actualV1Chain[idx] !== expectedKind,
    )
  ) {
    errors.push(
      `${modeLabel}: /api/v1/* wildcard middleware chain is [${actualV1Chain.join(", ")}], expected [${EXPECTED_V1_WILDCARD_MIDDLEWARE_CHAIN.join(", ")}]`,
    );
  }

  for (const key of EXPECTED_MULTI_HANDLER_COUNTS.keys()) {
    if (!groupedLive.has(key)) {
      errors.push(
        `${modeLabel}: expected multi-handler live route ${key} not found`,
      );
    }
  }

  for (const key of EXPECTED_PUBLIC_AUTH_RATE_LIMITED_ROUTES) {
    const info = groupedLive.get(key);
    if (!info) {
      errors.push(
        `${modeLabel}: expected rate-limited public auth route ${key} missing from live routes`,
      );
      continue;
    }
    const [first, second] = info.handlers;
    if (
      info.handlers.length !== 2 ||
      !first ||
      !second ||
      first.kind !== "authRateLimit" ||
      first.isTerminal ||
      !second.isOrpc ||
      !second.isTerminal
    ) {
      const actualSeq = info.handlers
        .map((h) =>
          h.isOrpc
            ? "orpcMountTerminal"
            : h.kind
              ? h.kind
              : h.isTerminal
                ? "<terminal>"
                : "<untagged-mw>",
        )
        .join(", ");
      errors.push(
        `${modeLabel}: rate-limited public auth route ${key} has handler sequence [${actualSeq}], expected [authRateLimit, orpcMountTerminal]`,
      );
    }
  }

  const liveSet = new Set<string>();
  const liveOrpcOps = new Set<string>();
  const liveHonoOps = new Set<string>();
  const addLive = (key: string) => {
    if (liveSet.has(key)) {
      errors.push(`${modeLabel}: duplicate live route ${key}`);
    }
    liveSet.add(key);
  };

  for (const [key, info] of groupedLive.entries()) {
    const expectedCount = EXPECTED_MULTI_HANDLER_COUNTS.get(key) ?? 1;
    if (info.registrations !== expectedCount) {
      errors.push(
        `${modeLabel}: live route ${key} has ${info.registrations} handler registrations, expected ${expectedCount}`,
      );
    }
    if (info.terminals === 0) {
      errors.push(`${modeLabel}: live route ${key} has no terminal handler`);
    } else if (info.terminals > 1) {
      errors.push(
        `${modeLabel}: duplicate live terminal handlers (${info.terminals}) on ${key}`,
      );
    }
    if (info.orpcTerminals > 0 && info.honoTerminals > 0) {
      errors.push(
        `${modeLabel}: live route ${key} has both oRPC and Hono terminal handlers`,
      );
    }
    if (info.method === "ALL") {
      if (info.routePath === "/mcp") {
        if (info.orpcTerminals > 0) {
          errors.push(
            `${modeLabel}: live route ${key} must not be owned by oRPC`,
          );
        }
        addLive("GET /mcp");
        addLive("POST /mcp");
        addLive("DELETE /mcp");
        liveHonoOps.add("GET /mcp");
        liveHonoOps.add("POST /mcp");
        liveHonoOps.add("DELETE /mcp");
      } else {
        errors.push(`${modeLabel}: unexpected live ALL route ${key}`);
      }
    } else {
      addLive(key);
      if (info.orpcTerminals > 0) liveOrpcOps.add(key);
      if (info.honoTerminals > 0) liveHonoOps.add(key);
    }
  }

  const ownershipOverlap = [...liveOrpcOps]
    .filter((key) => liveHonoOps.has(key))
    .sort();
  if (ownershipOverlap.length > 0) {
    errors.push(
      `${modeLabel}: overlap between live oRPC and live Hono routes (${ownershipOverlap.length}): ${ownershipOverlap.join(", ")}`,
    );
  }

  if (opts?.expectedOrpcOps) {
    const expectedOrpcSet = new Set(opts.expectedOrpcOps);
    if (liveOrpcOps.size !== expectedOrpcSet.size) {
      errors.push(
        `${modeLabel}: expected ${expectedOrpcSet.size} live oRPC routes, found ${liveOrpcOps.size}`,
      );
    }
    errors.push(
      ...diffSets(
        liveOrpcOps,
        expectedOrpcSet,
        "live-orpc",
        "concrete-orpc",
        modeLabel,
      ),
    );
  }

  if (opts?.expectedHonoV1Ops) {
    const expectedHonoV1Set = new Set(opts.expectedHonoV1Ops);
    const liveHonoV1Ops = new Set(
      [...liveHonoOps].filter((key) => key.includes(" /api/v1/")),
    );
    if (liveHonoV1Ops.size !== expectedHonoV1Set.size) {
      errors.push(
        `${modeLabel}: expected ${expectedHonoV1Set.size} live Hono v1 routes, found ${liveHonoV1Ops.size}`,
      );
    }
    errors.push(
      ...diffSets(
        liveHonoV1Ops,
        expectedHonoV1Set,
        "live-hono-v1",
        "expected-native-v1",
        modeLabel,
      ),
    );
  }

  if (opts?.expectedPublicV1Ops || opts?.expectedProtectedV1Ops) {
    const authMatches = v1Wildcards.filter((w) => w.kind === "auth");
    const idempotencyMatches = v1Wildcards.filter(
      (w) => w.kind === "idempotency",
    );
    if (authMatches.length !== 1) {
      errors.push(
        `${modeLabel}: expected exactly 1 tagged auth middleware on ALL /api/v1/*, found ${authMatches.length}`,
      );
    }
    if (idempotencyMatches.length !== 1) {
      errors.push(
        `${modeLabel}: expected exactly 1 tagged idempotency middleware on ALL /api/v1/*, found ${idempotencyMatches.length}`,
      );
    }
    const authIndex = authMatches[0]?.index;
    const idempotencyIndex = idempotencyMatches[0]?.index;
    if (authIndex !== undefined && idempotencyIndex !== undefined) {
      if (idempotencyIndex <= authIndex) {
        errors.push(
          `${modeLabel}: idempotency middleware (index ${idempotencyIndex}) must run after auth middleware (index ${authIndex})`,
        );
      }
      const preAuthEnd = v1Wildcards
        .filter((w) => w.index < authIndex)
        .at(-1)?.index;

      const publicSet = opts.expectedPublicV1Ops
        ? new Set(opts.expectedPublicV1Ops)
        : new Set<string>();
      const protectedSet = opts.expectedProtectedV1Ops
        ? new Set(opts.expectedProtectedV1Ops)
        : new Set<string>();

      const boundaryOverlap = [...publicSet]
        .filter((key) => protectedSet.has(key))
        .sort();
      if (boundaryOverlap.length > 0) {
        errors.push(
          `${modeLabel}: overlap between public and protected v1 routes (${boundaryOverlap.length}): ${boundaryOverlap.join(", ")}`,
        );
      }

      const livePublicV1BeforeAuth = new Set<string>();
      const liveProtectedV1AfterAuth = new Set<string>();

      for (const [key, info] of groupedLive.entries()) {
        if (!key.includes(" /api/v1/")) continue;
        const indices = info.handlers.map((h) => h.index);
        const allBeforeAuth = indices.every(
          (idx) =>
            idx < authIndex && (preAuthEnd === undefined || idx > preAuthEnd),
        );
        const allAfterAuthAndIdempotency = indices.every(
          (idx) => idx > authIndex && idx > idempotencyIndex,
        );
        if (allBeforeAuth) {
          livePublicV1BeforeAuth.add(key);
        } else if (allAfterAuthAndIdempotency) {
          liveProtectedV1AfterAuth.add(key);
        } else {
          errors.push(
            `${modeLabel}: live v1 route ${key} registered at invalid middleware boundary indices [${indices.join(", ")}] (preAuthEnd=${String(preAuthEnd)}, auth=${authIndex}, idempotency=${idempotencyIndex})`,
          );
        }
      }

      if (opts.expectedPublicV1Ops) {
        if (livePublicV1BeforeAuth.size !== publicSet.size) {
          errors.push(
            `${modeLabel}: expected ${publicSet.size} live public v1 routes before auth, found ${livePublicV1BeforeAuth.size}`,
          );
        }
        errors.push(
          ...diffSets(
            livePublicV1BeforeAuth,
            publicSet,
            "live-public-v1-before-auth",
            "expected-public-v1",
            modeLabel,
          ),
        );
      }

      if (opts.expectedProtectedV1Ops) {
        if (liveProtectedV1AfterAuth.size !== protectedSet.size) {
          errors.push(
            `${modeLabel}: expected ${protectedSet.size} live protected v1 routes after auth+idempotency, found ${liveProtectedV1AfterAuth.size}`,
          );
        }
        errors.push(
          ...diffSets(
            liveProtectedV1AfterAuth,
            protectedSet,
            "live-protected-v1-after-auth",
            "expected-protected-v1",
            modeLabel,
          ),
        );
      }

      if (opts.expectedPublicV1Ops && opts.expectedProtectedV1Ops) {
        const liveV1Keys = new Set(
          [...liveSet].filter((key) => key.includes(" /api/v1/")),
        );
        const accountedV1 = new Set([...publicSet, ...protectedSet]);
        errors.push(
          ...diffSets(
            liveV1Keys,
            accountedV1,
            "live-v1",
            "public+protected-v1",
            modeLabel,
          ),
        );
      }
    }
  }

  return { liveSet, liveOrpcOps, liveHonoOps, errors };
}

export interface ImplementedProcedureLike {
  readonly path: readonly string[];
  readonly procedure: unknown;
  readonly method: string;
  readonly fullPath: string;
}

export async function verifyConcreteOrpcRouter<TRouter, TContract>(opts: {
  contract: TContract;
  router: TRouter;
  expectedCount: number;
  label?: string;
  enumerateImplementedProceduresAsync: (
    router: TRouter,
  ) => Promise<readonly ImplementedProcedureLike[]>;
  walkProcedureContractsSync: (
    target: unknown,
    cb: (proc: unknown, path: readonly string[]) => void,
  ) => readonly { path: readonly string[] }[] | void;
  resolveContractedProcedure: (
    router: TRouter,
    contract: unknown,
    path: readonly string[],
  ) => Promise<unknown>;
  getOpenAPIMeta: (proc: unknown) => OpenApiMetaLike | undefined;
}): Promise<{ concreteKeys: Set<string>; count: number; errors: string[] }> {
  const {
    contract,
    router,
    expectedCount,
    label = "orpc",
    enumerateImplementedProceduresAsync,
    walkProcedureContractsSync,
    resolveContractedProcedure,
    getOpenAPIMeta,
  } = opts;
  const contractLabel = `${label}Contract`;
  const routerLabel = `${label}Router`;
  const errors: string[] = [];

  const implemented = await enumerateImplementedProceduresAsync(router);
  const implementedByPath = new Map<string, string>();
  const concreteKeys = new Set<string>();

  for (const entry of implemented) {
    const segName = entry.path.join(".");
    const key = `${entry.method.toUpperCase()} ${entry.fullPath}`;
    if (implementedByPath.has(segName)) {
      errors.push(`${routerLabel} duplicate procedure path "${segName}"`);
    }
    implementedByPath.set(segName, key);
    if (concreteKeys.has(key)) {
      errors.push(
        `${routerLabel} duplicate route key "${key}" at "${segName}"`,
      );
    }
    concreteKeys.add(key);
  }

  if (implemented.length !== expectedCount) {
    errors.push(
      `expected ${expectedCount} ${routerLabel} concrete procedures from enumerateImplementedProceduresAsync, found ${implemented.length}`,
    );
  }
  if (concreteKeys.size !== expectedCount) {
    errors.push(
      `expected ${expectedCount} unique ${routerLabel} concrete route keys, found ${concreteKeys.size}`,
    );
  }

  const collectWalked = (target: unknown, targetLabel: string) => {
    const entries: Array<{
      proc: unknown;
      segs: readonly string[];
      segName: string;
      key: string;
    }> = [];
    const byPath = new Map<string, string>();
    const keys = new Set<string>();
    const lazyResults = walkProcedureContractsSync(target, (proc, segs) => {
      const meta = getOpenAPIMeta(proc);
      const segName = segs.join(".");
      if (!meta?.path || !meta.method) {
        errors.push(
          `${targetLabel} procedure "${segName}" missing OpenAPI method/path`,
        );
        return;
      }
      const key = `${meta.method.toUpperCase()} ${joinHttpPath(meta.prefix, meta.path)}`;
      if (byPath.has(segName)) {
        errors.push(`${targetLabel} duplicate procedure "${segName}"`);
      }
      byPath.set(segName, key);
      if (keys.has(key)) {
        errors.push(
          `${targetLabel} duplicate route key "${key}" at "${segName}"`,
        );
      }
      keys.add(key);
      entries.push({ proc, segs: [...segs], segName, key });
    });
    if (lazyResults && lazyResults.length > 0) {
      errors.push(
        `${targetLabel} contains unexpected lazy contract entries: ${lazyResults.map((item) => item.path.join(".")).join(", ")}`,
      );
    }
    if (entries.length !== expectedCount) {
      errors.push(
        `expected ${expectedCount} ${targetLabel} procedures, found ${entries.length}`,
      );
    }
    if (keys.size !== expectedCount) {
      errors.push(
        `expected ${expectedCount} unique ${targetLabel} route keys, found ${keys.size}`,
      );
    }
    return { entries, byPath, keys };
  };

  const declared = collectWalked(contract, contractLabel);
  const hiddenContract = getHiddenRouterContract(router);
  const routerContract =
    hiddenContract === undefined
      ? (() => {
          errors.push(
            `${routerLabel} is missing hidden router contract (${String(HIDDEN_ROUTER_CONTRACT_SYMBOL)})`,
          );
          return {
            entries: [] as Array<{
              proc: unknown;
              segs: readonly string[];
              segName: string;
              key: string;
            }>,
            byPath: new Map<string, string>(),
            keys: new Set<string>(),
          };
        })()
      : collectWalked(hiddenContract, `${routerLabel}.contract`);

  const verifyResolution = async (
    entries: readonly {
      proc: unknown;
      segs: readonly string[];
      segName: string;
      key: string;
    }[],
    sourceLabel: string,
  ) => {
    for (const item of entries) {
      const resolved = await resolveContractedProcedure(
        router,
        item.proc,
        item.segs,
      ).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      if (!resolved.ok) {
        const detail =
          resolved.error instanceof Error
            ? resolved.error.message
            : String(resolved.error);
        errors.push(
          `concrete oRPC resolution failed for ${sourceLabel} "${item.segName}" (${item.key}): ${detail}`,
        );
        continue;
      }

      const resolvedMeta = getOpenAPIMeta(resolved.value);
      if (!resolvedMeta?.path || !resolvedMeta.method) {
        errors.push(
          `resolved ${routerLabel} procedure "${item.segName}" missing OpenAPI method/path`,
        );
      } else {
        const resolvedKey = `${resolvedMeta.method.toUpperCase()} ${joinHttpPath(resolvedMeta.prefix, resolvedMeta.path)}`;
        if (resolvedKey !== item.key) {
          errors.push(
            `${routerLabel} route mismatch for "${item.segName}": ${sourceLabel} ${item.key} != resolved ${resolvedKey}`,
          );
        }
      }

      const implementedKey = implementedByPath.get(item.segName);
      if (implementedKey === undefined) {
        errors.push(
          `${sourceLabel} procedure "${item.segName}" (${item.key}) missing from enumerateImplementedProceduresAsync`,
        );
      } else if (implementedKey !== item.key) {
        errors.push(
          `${routerLabel} enumerated route mismatch for "${item.segName}": ${sourceLabel} ${item.key} != enumerated ${implementedKey}`,
        );
      }
    }
  };

  await verifyResolution(declared.entries, contractLabel);
  await verifyResolution(routerContract.entries, `${routerLabel}.contract`);

  for (const [segName, key] of declared.byPath.entries()) {
    const routerKey = routerContract.byPath.get(segName);
    if (routerKey === undefined) {
      errors.push(
        `${contractLabel} procedure "${segName}" (${key}) missing from ${routerLabel} attached contract`,
      );
    } else if (routerKey !== key) {
      errors.push(
        `${routerLabel} attached contract mismatch for "${segName}": contract ${key} != router ${routerKey}`,
      );
    }
  }

  errors.push(
    ...diffSets(
      new Set(implementedByPath.keys()),
      new Set(declared.byPath.keys()),
      `enumerated-${routerLabel}`,
      contractLabel,
      `${label}-concrete-paths`,
    ),
    ...diffSets(
      concreteKeys,
      declared.keys,
      `enumerated-${routerLabel}`,
      contractLabel,
      `${label}-concrete-routes`,
    ),
    ...diffSets(
      new Set(routerContract.byPath.keys()),
      new Set(declared.byPath.keys()),
      `${routerLabel}-attached-contract`,
      contractLabel,
      `${label}-router-contract-paths`,
    ),
    ...diffSets(
      routerContract.keys,
      declared.keys,
      `${routerLabel}-attached-contract`,
      contractLabel,
      `${label}-router-contract-routes`,
    ),
    ...diffSets(
      new Set(routerContract.byPath.keys()),
      new Set(implementedByPath.keys()),
      `${routerLabel}-attached-contract`,
      `enumerated-${routerLabel}`,
      `${label}-router-contract-vs-implemented-paths`,
    ),
    ...diffSets(
      routerContract.keys,
      concreteKeys,
      `${routerLabel}-attached-contract`,
      `enumerated-${routerLabel}`,
      `${label}-router-contract-vs-implemented-routes`,
    ),
  );

  return { concreteKeys, count: concreteKeys.size, errors };
}

export function validateOpenApiDocument(
  doc: unknown,
  opts: {
    modeLabel: string;
    metricsEnabled: boolean;
    expectedTotal: number;
    liveSet: Set<string>;
    contractNativeSet: Set<string>;
    declaredStatusesByOp: ReadonlyMap<string, ReadonlySet<string>>;
  },
): { errors: string[]; schemaCount: number } {
  const {
    modeLabel,
    metricsEnabled,
    expectedTotal,
    liveSet,
    contractNativeSet,
    declaredStatusesByOp,
  } = opts;
  const errors: string[] = [];
  if (!isRecord(doc)) {
    return {
      errors: [`${modeLabel}: OpenAPI document must be an object`],
      schemaCount: 0,
    };
  }
  if (doc.openapi !== "3.1.0") {
    errors.push(
      `${modeLabel}: expected openapi "3.1.0", found "${String(doc.openapi)}"`,
    );
  }

  const components = isRecord(doc.components) ? doc.components : {};
  const componentsSchemas = isRecord(components.schemas)
    ? components.schemas
    : {};
  const schemaCount = Object.keys(componentsSchemas).length;
  if (!Object.hasOwn(componentsSchemas, "StandardErrorEnvelope")) {
    errors.push(
      `${modeLabel}: missing components.schemas.StandardErrorEnvelope`,
    );
  }
  for (const [schemaName, schemaObj] of Object.entries(componentsSchemas)) {
    if (!isConcreteSchema(schemaObj, componentsSchemas)) {
      errors.push(
        `${modeLabel}: empty or non-concrete component schema components.schemas.${schemaName}`,
      );
    }
  }

  const refs: Array<{ ref: string; trail: string }> = [];
  collectRefs(doc, "$", refs);
  for (const { ref, trail } of refs) {
    if (ref.startsWith("#/$defs/")) {
      errors.push(`${modeLabel}: unhoisted $defs ref "${ref}" at ${trail}`);
    } else if (!ref.startsWith(SCHEMA_REF_PREFIX)) {
      errors.push(`${modeLabel}: unsupported $ref "${ref}" at ${trail}`);
    } else {
      const target = ref.slice(SCHEMA_REF_PREFIX.length);
      if (!Object.hasOwn(componentsSchemas, target)) {
        errors.push(`${modeLabel}: broken $ref "${ref}" at ${trail}`);
      }
    }
  }

  const docOps: Array<{
    key: string;
    method: string;
    routePath: string;
    op: JsonRecord;
    pathParams: unknown[];
  }> = [];
  const docPaths = isRecord(doc.paths) ? doc.paths : {};
  const pathRefs: Array<{ ref: string; trail: string }> = [];
  collectRefs(docPaths, "$.paths", pathRefs);
  const reachableSchemas = new Set<string>();
  const pendingSchemas: string[] = [];
  for (const { ref } of pathRefs) {
    if (!ref.startsWith(SCHEMA_REF_PREFIX)) continue;
    const target = ref.slice(SCHEMA_REF_PREFIX.length);
    if (Object.hasOwn(componentsSchemas, target)) {
      pendingSchemas.push(target);
    }
  }
  while (pendingSchemas.length > 0) {
    const schemaName = pendingSchemas.pop();
    if (schemaName === undefined || reachableSchemas.has(schemaName)) continue;
    reachableSchemas.add(schemaName);
    const nestedRefs: Array<{ ref: string; trail: string }> = [];
    collectRefs(
      componentsSchemas[schemaName],
      `$.components.schemas.${schemaName}`,
      nestedRefs,
    );
    for (const { ref } of nestedRefs) {
      if (!ref.startsWith(SCHEMA_REF_PREFIX)) continue;
      const target = ref.slice(SCHEMA_REF_PREFIX.length);
      if (
        Object.hasOwn(componentsSchemas, target) &&
        !reachableSchemas.has(target)
      ) {
        pendingSchemas.push(target);
      }
    }
  }
  for (const schemaName of Object.keys(componentsSchemas).sort()) {
    if (!reachableSchemas.has(schemaName)) {
      errors.push(
        `${modeLabel}: unreachable component schema components.schemas.${schemaName}`,
      );
    }
  }
  for (const [routePath, rawItem] of Object.entries(docPaths)) {
    if (!isRecord(rawItem)) continue;
    const pathParams = Array.isArray(rawItem.parameters)
      ? rawItem.parameters
      : [];
    for (const m of HTTP_METHODS) {
      const rawOp = rawItem[m];
      if (!isRecord(rawOp)) continue;
      const method = m.toUpperCase();
      docOps.push({
        key: `${method} ${routePath}`,
        method,
        routePath,
        op: rawOp,
        pathParams,
      });
    }
  }
  const docSet = new Set(docOps.map((o) => o.key));
  const opByKey = new Map(docOps.map((o) => [o.key, o]));

  if (liveSet.size !== expectedTotal) {
    errors.push(
      `${modeLabel}: expected ${expectedTotal} live routes, found ${liveSet.size}`,
    );
  }
  if (docSet.size !== expectedTotal) {
    errors.push(
      `${modeLabel}: expected ${expectedTotal} documented operations, found ${docSet.size}`,
    );
  }

  if (metricsEnabled) {
    if (!liveSet.has("GET /metrics") || !docSet.has("GET /metrics")) {
      errors.push(
        `${modeLabel}: GET /metrics must exist in both live and OpenAPI`,
      );
    }
  } else if (
    liveSet.has("GET /metrics") ||
    docSet.has("GET /metrics") ||
    contractNativeSet.has("GET /metrics")
  ) {
    errors.push(
      `${modeLabel}: GET /metrics must be absent from live, contract+native, and OpenAPI`,
    );
  }

  errors.push(
    ...diffSets(
      liveSet,
      contractNativeSet,
      "live",
      "contract+native",
      modeLabel,
    ),
    ...diffSets(
      contractNativeSet,
      docSet,
      "contract+native",
      "openapi",
      modeLabel,
    ),
    ...diffSets(liveSet, docSet, "live", "openapi", modeLabel),
  );

  for (const key of BODYLESS_MUTATION_ROUTES) {
    if (!docSet.has(key)) {
      errors.push(
        `${modeLabel}: BODYLESS_MUTATION_ROUTES entry ${key} not found in OpenAPI`,
      );
    }
  }
  for (const key of Object.keys(EXPECTED_NON_200_SUCCESS_STATUSES)) {
    if (!docSet.has(key)) {
      errors.push(
        `${modeLabel}: EXPECTED_NON_200_SUCCESS_STATUSES entry ${key} not found in OpenAPI`,
      );
    }
  }
  for (const key of declaredStatusesByOp.keys()) {
    if (!docSet.has(key)) {
      errors.push(
        `${modeLabel}: declaredStatusesByOp entry ${key} not found in OpenAPI`,
      );
    }
  }

  const securitySchemes = isRecord(components.securitySchemes)
    ? components.securitySchemes
    : {};
  const referencedSchemes = new Set<string>();
  const collectSecurityRefs = (sec: unknown) => {
    if (!Array.isArray(sec)) return;
    for (const req of sec) {
      if (!isRecord(req)) continue;
      for (const schemeName of Object.keys(req)) {
        referencedSchemes.add(schemeName);
      }
    }
  };
  collectSecurityRefs(doc.security);
  for (const { op } of docOps) {
    collectSecurityRefs(op.security);
  }
  for (const schemeName of referencedSchemes) {
    if (!Object.hasOwn(securitySchemes, schemeName)) {
      errors.push(
        `${modeLabel}: referenced security scheme "${schemeName}" missing from components.securitySchemes`,
      );
    }
  }
  for (const schemeName of Object.keys(securitySchemes)) {
    if (!referencedSchemes.has(schemeName)) {
      errors.push(
        `${modeLabel}: unused security scheme components.securitySchemes.${schemeName}`,
      );
    }
  }

  const seenOpIds = new Map<string, string>();
  for (const { key, method, routePath, op, pathParams } of docOps) {
    const opId =
      typeof op.operationId === "string" ? op.operationId.trim() : "";
    if (!opId) {
      errors.push(`${modeLabel}: ${key} missing operationId`);
    } else if (seenOpIds.has(opId)) {
      errors.push(
        `${modeLabel}: duplicate operationId "${opId}" on ${seenOpIds.get(opId)} and ${key}`,
      );
    } else {
      seenOpIds.set(opId, key);
    }

    const responses = isRecord(op.responses) ? op.responses : {};
    const actualTwoXx = Object.keys(responses)
      .filter((code) => /^2\d\d$/u.test(code))
      .sort();
    const expectedTwoXx = [
      ...(EXPECTED_NON_200_SUCCESS_STATUSES[key] ?? ["200"]),
    ].sort();
    if (actualTwoXx.join(",") !== expectedTwoXx.join(",")) {
      errors.push(
        `${modeLabel}: ${key} expected 2xx statuses [${expectedTwoXx.join(", ")}], found [${actualTwoXx.join(", ")}]`,
      );
    }
    const declaredStatuses = declaredStatusesByOp.get(key);
    if (!declaredStatuses || declaredStatuses.size === 0) {
      errors.push(`${modeLabel}: ${key} missing declared response statuses`);
    } else {
      const actualStatuses = new Set(Object.keys(responses));
      const missingStatuses = [...declaredStatuses]
        .filter((status) => !actualStatuses.has(status))
        .sort();
      const extraStatuses = [...actualStatuses]
        .filter((status) => !declaredStatuses.has(status))
        .sort();
      for (const status of missingStatuses) {
        errors.push(
          `${modeLabel}: ${key} missing declared response status ${status}`,
        );
      }
      for (const status of extraStatuses) {
        errors.push(
          `${modeLabel}: ${key} declares unexpected response status ${status}`,
        );
      }
    }
    for (const [status, rawResp] of Object.entries(responses)) {
      if (!isRecord(rawResp)) {
        errors.push(`${modeLabel}: ${key} ${status} invalid response object`);
        continue;
      }
      const isBodyless =
        status === "304" || BODYLESS_RESPONSE_KEYS.has(`${key} ${status}`);
      const content = isRecord(rawResp.content) ? rawResp.content : undefined;
      const mediaEntries = content ? Object.entries(content) : [];
      if (isBodyless) {
        if (rawResp.content !== undefined) {
          errors.push(
            `${modeLabel}: ${key} ${status} must be bodyless (no content)`,
          );
        }
      } else if (mediaEntries.length === 0) {
        errors.push(
          `${modeLabel}: ${key} ${status} missing response content schema`,
        );
      } else {
        for (const [mt, media] of mediaEntries) {
          if (
            !isRecord(media) ||
            !isConcreteSchema(media.schema, componentsSchemas)
          ) {
            errors.push(
              `${modeLabel}: ${key} ${status} (${mt}) has empty or non-concrete response schema`,
            );
          }
        }
      }
    }

    if (BODY_METHODS.has(method)) {
      if (BODYLESS_MUTATION_ROUTES.has(key)) {
        if (op.requestBody !== undefined) {
          errors.push(
            `${modeLabel}: bodyless mutation ${key} must not declare requestBody`,
          );
        }
      } else if (op.requestBody === undefined) {
        errors.push(
          `${modeLabel}: body-bearing mutation ${key} is missing OpenAPI requestBody`,
        );
      }
    }

    if (op.requestBody !== undefined) {
      const rb = isRecord(op.requestBody) ? op.requestBody : undefined;
      const content = rb && isRecord(rb.content) ? rb.content : undefined;
      const mediaEntries = content ? Object.entries(content) : [];
      if (mediaEntries.length === 0) {
        errors.push(`${modeLabel}: ${key} has empty requestBody.content`);
      }
      for (const [mt, media] of mediaEntries) {
        if (
          !isRecord(media) ||
          !isConcreteSchema(media.schema, componentsSchemas)
        ) {
          errors.push(
            `${modeLabel}: ${key} requestBody (${mt}) has empty or non-concrete schema`,
          );
        }
      }
    }

    const placeholders = [...routePath.matchAll(/\{([^}]+)\}/gu)].map(
      (m) => m[1]!,
    );
    const placeholderSet = new Set(placeholders);
    const opParams = Array.isArray(op.parameters) ? op.parameters : [];
    const allParams = [...pathParams, ...opParams];
    for (const rawParam of allParams) {
      if (!isRecord(rawParam)) {
        errors.push(`${modeLabel}: ${key} has non-object parameter`);
        continue;
      }
      const pName =
        typeof rawParam.name === "string" ? rawParam.name.trim() : "";
      const pIn = typeof rawParam.in === "string" ? rawParam.in : "";
      if (!pName || !pIn) {
        errors.push(`${modeLabel}: ${key} has parameter missing name or in`);
        continue;
      }
      if (!isConcreteSchema(rawParam.schema, componentsSchemas)) {
        errors.push(
          `${modeLabel}: ${key} ${pIn} parameter "${pName}" has empty or non-concrete schema`,
        );
      }
    }
    const declaredPathParams = allParams.filter(
      (p): p is JsonRecord => isRecord(p) && p.in === "path",
    );
    const seenPathParamNames = new Set<string>();
    for (const p of declaredPathParams) {
      const name = typeof p.name === "string" ? p.name : "";
      if (!name || !placeholderSet.has(name)) {
        errors.push(`${modeLabel}: ${key} has stray path parameter "${name}"`);
      } else if (seenPathParamNames.has(name)) {
        errors.push(
          `${modeLabel}: ${key} has duplicate path parameter "${name}"`,
        );
      }
      seenPathParamNames.add(name);
      if (p.required !== true) {
        errors.push(
          `${modeLabel}: ${key} path parameter "${name}" must have required: true`,
        );
      }
    }
    for (const name of placeholders) {
      if (!seenPathParamNames.has(name)) {
        errors.push(
          `${modeLabel}: ${key} missing in:"path" parameter for "{${name}}"`,
        );
      }
    }

    if (routePath.startsWith("/api/v1/")) {
      const errResps = Object.entries(responses).filter(([code]) =>
        /^[45]\d\d$/u.test(code),
      );
      if (errResps.length === 0) {
        errors.push(`${modeLabel}: ${key} missing 4xx/5xx error responses`);
      }
      for (const [code, rawResp] of errResps) {
        const content =
          isRecord(rawResp) && isRecord(rawResp.content)
            ? rawResp.content
            : undefined;
        const jsonMedia =
          content && isRecord(content["application/json"])
            ? content["application/json"]
            : undefined;
        const schema = jsonMedia?.schema;
        const hasStdRef =
          isRecord(schema) && schema.$ref === STANDARD_ERROR_REF;
        if (!hasStdRef) {
          errors.push(
            `${modeLabel}: ${key} ${code} error response must reference ${STANDARD_ERROR_REF}`,
          );
        }
      }
      if (TIMEOUT_EXEMPT_V1_ROUTES.has(key)) {
        if ("504" in responses) {
          errors.push(
            `${modeLabel}: timeout-exempt ${key} must not declare 504`,
          );
        }
      } else if (!("504" in responses)) {
        errors.push(
          `${modeLabel}: timeout-eligible ${key} missing 504 response`,
        );
      }
      if (!NON_BODY_V1_METHODS.has(method) && !("413" in responses)) {
        errors.push(
          `${modeLabel}: non-GET/HEAD/OPTIONS ${key} missing 413 response`,
        );
      }
    }
  }

  for (const key of IDEMPOTENT_POST_ROUTES) {
    const entry = opByKey.get(key);
    if (!entry) {
      errors.push(`${modeLabel}: idempotent route ${key} missing from OpenAPI`);
      continue;
    }
    const allParams = [
      ...entry.pathParams,
      ...(Array.isArray(entry.op.parameters) ? entry.op.parameters : []),
    ];
    const keyHeader = findHeaderParam(allParams, "Idempotency-Key");
    if (!keyHeader || !isConcreteSchema(keyHeader.schema, componentsSchemas)) {
      errors.push(
        `${modeLabel}: ${key} missing in:"header" parameter "Idempotency-Key" with concrete schema`,
      );
    }
    const responses = isRecord(entry.op.responses) ? entry.op.responses : {};
    for (const [status, rawResp] of Object.entries(responses)) {
      if (!/^\d{3}$/u.test(status) || !isRecord(rawResp)) continue;
      const code = Number(status);
      const replayHeader = findResponseHeader(rawResp, "Idempotency-Replayed");
      if (code >= 200 && code < 500) {
        if (
          !replayHeader ||
          !isConcreteSchema(replayHeader.schema, componentsSchemas)
        ) {
          errors.push(
            `${modeLabel}: ${key} ${status} missing response header "Idempotency-Replayed" with concrete schema`,
          );
        }
      } else if (code >= 500 && replayHeader !== undefined) {
        errors.push(
          `${modeLabel}: ${key} ${status} must not declare response header "Idempotency-Replayed"`,
        );
      }
    }
  }

  for (const key of CONDITIONAL_GET_ROUTES) {
    const entry = opByKey.get(key);
    if (!entry) {
      errors.push(
        `${modeLabel}: conditional GET route ${key} missing from OpenAPI`,
      );
      continue;
    }
    const allParams = [
      ...entry.pathParams,
      ...(Array.isArray(entry.op.parameters) ? entry.op.parameters : []),
    ];
    const ifNoneMatch = findHeaderParam(allParams, "If-None-Match");
    if (
      !ifNoneMatch ||
      !isConcreteSchema(ifNoneMatch.schema, componentsSchemas)
    ) {
      errors.push(
        `${modeLabel}: ${key} missing in:"header" parameter "If-None-Match" with concrete schema`,
      );
    }
    const responses = isRecord(entry.op.responses) ? entry.op.responses : {};
    for (const status of ["200", "304"] as const) {
      const rawResp = responses[status];
      if (!isRecord(rawResp)) {
        errors.push(
          `${modeLabel}: ${key} missing required conditional response status ${status}`,
        );
        continue;
      }
      if (status === "304" && rawResp.content !== undefined) {
        errors.push(`${modeLabel}: ${key} 304 must be bodyless (no content)`);
      }
      const etagHeader = findResponseHeader(rawResp, "ETag");
      if (
        !etagHeader ||
        !isConcreteSchema(etagHeader.schema, componentsSchemas)
      ) {
        errors.push(
          `${modeLabel}: ${key} ${status} missing response header "ETag" with concrete schema`,
        );
      }
    }
  }

  for (const key of UPSTREAM_502_ROUTES) {
    const entry = opByKey.get(key);
    if (!entry) {
      errors.push(
        `${modeLabel}: upstream-calling route ${key} missing from OpenAPI`,
      );
      continue;
    }
    const responses = isRecord(entry.op.responses) ? entry.op.responses : {};
    const resp502 = responses["502"];
    const content =
      isRecord(resp502) && isRecord(resp502.content)
        ? resp502.content
        : undefined;
    const jsonMedia =
      content && isRecord(content["application/json"])
        ? content["application/json"]
        : undefined;
    if (
      !isRecord(jsonMedia?.schema) ||
      jsonMedia.schema.$ref !== STANDARD_ERROR_REF
    ) {
      errors.push(
        `${modeLabel}: upstream-calling ${key} missing 502 response referencing ${STANDARD_ERROR_REF}`,
      );
    }
  }

  for (const [key, rule] of Object.entries(REQUIRED_OPERATION_RULES)) {
    if (rule.onlyWhenMetricsEnabled && !metricsEnabled) continue;
    const entry = opByKey.get(key);
    if (!entry) {
      errors.push(
        `${modeLabel}: required operation ${key} missing from OpenAPI`,
      );
      continue;
    }
    const allParams = [
      ...entry.pathParams,
      ...(Array.isArray(entry.op.parameters) ? entry.op.parameters : []),
    ];
    for (const hdrCheck of rule.requiredRequestHeaders ?? []) {
      const matched = findHeaderParam(allParams, hdrCheck.name);
      if (!matched || !isConcreteSchema(matched.schema, componentsSchemas)) {
        errors.push(
          `${modeLabel}: ${key} missing in:"header" parameter "${hdrCheck.name}" with concrete schema`,
        );
      } else if (hdrCheck.required && matched.required !== true) {
        errors.push(
          `${modeLabel}: ${key} header parameter "${hdrCheck.name}" must have required: true`,
        );
      }
    }
    for (const forbiddenHeader of rule.forbiddenRequestHeaders ?? []) {
      if (findHeaderParam(allParams, forbiddenHeader) !== undefined) {
        errors.push(
          `${modeLabel}: ${key} must not declare header parameter "${forbiddenHeader}"`,
        );
      }
    }
    if (
      rule.requiredRequestMediaTypes &&
      rule.requiredRequestMediaTypes.length > 0
    ) {
      const rb = isRecord(entry.op.requestBody)
        ? entry.op.requestBody
        : undefined;
      const rbContent = rb && isRecord(rb.content) ? rb.content : undefined;
      for (const mt of rule.requiredRequestMediaTypes) {
        const media = rbContent?.[mt];
        if (
          !isRecord(media) ||
          !isConcreteSchema(media.schema, componentsSchemas)
        ) {
          errors.push(
            `${modeLabel}: ${key} requestBody missing concrete ${mt} schema`,
          );
        }
      }
    }
    const responses = isRecord(entry.op.responses) ? entry.op.responses : {};
    for (const forbidden of rule.forbiddenStatuses ?? []) {
      if (forbidden in responses) {
        errors.push(
          `${modeLabel}: ${key} must not declare status ${forbidden}`,
        );
      }
    }
    for (const check of rule.required) {
      const rawResp = responses[check.status];
      if (!isRecord(rawResp)) {
        errors.push(
          `${modeLabel}: ${key} missing required response status ${check.status}`,
        );
        continue;
      }
      const content = isRecord(rawResp.content) ? rawResp.content : undefined;
      const mediaEntries = content ? Object.entries(content) : [];
      if (check.bodyless) {
        if (rawResp.content !== undefined) {
          errors.push(
            `${modeLabel}: ${key} ${check.status} must be bodyless (no content)`,
          );
        }
      } else {
        if (mediaEntries.length === 0) {
          errors.push(
            `${modeLabel}: ${key} ${check.status} missing required response content`,
          );
        }
        for (const mt of check.mediaTypes ?? []) {
          const media = content?.[mt];
          if (
            !isRecord(media) ||
            !isConcreteSchema(media.schema, componentsSchemas)
          ) {
            errors.push(
              `${modeLabel}: ${key} ${check.status} missing concrete ${mt} schema`,
            );
          }
        }
        for (const [mt, media] of mediaEntries) {
          if (
            !isRecord(media) ||
            !isConcreteSchema(media.schema, componentsSchemas)
          ) {
            errors.push(
              `${modeLabel}: ${key} ${check.status} (${mt}) has non-concrete schema`,
            );
          }
        }
        if (check.requiredRef) {
          const jsonMedia =
            content && isRecord(content["application/json"])
              ? content["application/json"]
              : undefined;
          if (
            !isRecord(jsonMedia?.schema) ||
            jsonMedia.schema.$ref !== check.requiredRef
          ) {
            errors.push(
              `${modeLabel}: ${key} ${check.status} must reference ${check.requiredRef}`,
            );
          }
        }
        if (check.requiredUnionRefs && check.requiredUnionRefs.length > 0) {
          const jsonMedia =
            content && isRecord(content["application/json"])
              ? content["application/json"]
              : undefined;
          const schema = jsonMedia?.schema;
          const isUnion =
            isRecord(schema) &&
            (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf));
          const unionRefs = new Set<string>();
          if (isUnion) collectUnionRefs(schema, unionRefs);
          if (
            !isUnion ||
            !isConcreteSchema(schema, componentsSchemas) ||
            !check.requiredUnionRefs.every((ref) => unionRefs.has(ref))
          ) {
            errors.push(
              `${modeLabel}: ${key} ${check.status} must be a concrete union containing ${check.requiredUnionRefs.join(" and ")}`,
            );
          }
        }
      }
      for (const expectedHeader of check.headers ?? []) {
        const headerObj = findResponseHeader(rawResp, expectedHeader);
        if (
          !headerObj ||
          !isConcreteSchema(headerObj.schema, componentsSchemas)
        ) {
          errors.push(
            `${modeLabel}: ${key} ${check.status} missing response header "${expectedHeader}" with concrete schema`,
          );
        }
      }
    }
  }

  return { errors, schemaCount };
}

function diffSets(
  a: Set<string>,
  b: Set<string>,
  la: string,
  lb: string,
  prefix: string,
): string[] {
  const onlyA = [...a].filter((x) => !b.has(x)).sort();
  const onlyB = [...b].filter((x) => !a.has(x)).sort();
  return [
    ...(onlyA.length
      ? [`${prefix}: only in ${la} (${onlyA.length}): ${onlyA.join(", ")}`]
      : []),
    ...(onlyB.length
      ? [`${prefix}: only in ${lb} (${onlyB.length}): ${onlyB.join(", ")}`]
      : []),
  ];
}

function collectRefs(
  value: unknown,
  trail: string,
  out: Array<{ ref: string; trail: string }>,
): void {
  if (Array.isArray(value)) {
    value.forEach((item, idx) => collectRefs(item, `${trail}[${idx}]`, out));
    return;
  }
  if (!isRecord(value)) return;
  for (const [k, v] of Object.entries(value)) {
    if (k === "$ref" && typeof v === "string") {
      out.push({ ref: v, trail });
    } else {
      collectRefs(v, `${trail}.${k}`, out);
    }
  }
}

const CODEC_OPENAPI_KEYS = [
  "method",
  "path",
  "prefix",
  "inputStructure",
  "outputStructure",
  "queryStyles",
  "paramsStyles",
  "requestBodyHint",
  "responseBodyHint",
] as const;
const ZOD_RUNTIME_RE = /\$ZodError\b|\bZodError\b|zod\/v4/u;

const normalizeCodecMeta = (raw: unknown): JsonRecord => {
  const oa = isRecord(raw) ? raw : {};
  const entries = CODEC_OPENAPI_KEYS.flatMap<readonly [string, unknown]>(
    (key) => {
      const val = oa[key];
      if (val === undefined) return [];
      if (key === "queryStyles" || key === "paramsStyles") {
        if (!isRecord(val)) return [];
        const styleEntries = Object.entries(val)
          .filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          )
          .sort(([a], [b]) => a.localeCompare(b));
        return styleEntries.length > 0
          ? [[key, Object.fromEntries(styleEntries)]]
          : [];
      }
      return [[key, val]];
    },
  );
  return Object.fromEntries(entries);
};

async function checkClientRoutesSource() {
  const errors: string[] = [];
  const emitScriptPath = "packages/shared/scripts/emit-client-routes.ts";
  if (!(await Bun.file(path.join(ROOT, emitScriptPath)).exists())) {
    errors.push(`missing ${emitScriptPath}`);
  }
  const sharedPkg = (await Bun.file(
    path.join(ROOT, "packages/shared/package.json"),
  ).json()) as {
    exports?: Record<string, { types?: string; import?: string } | undefined>;
    scripts?: Record<string, string | undefined>;
  };
  const clientRoutesExport = sharedPkg.exports?.["./client-routes"];
  if (
    clientRoutesExport?.import !== "./dist/contract/client-routes.js" ||
    clientRoutesExport?.types !== "./dist/contract/client-routes.d.ts"
  ) {
    errors.push(
      'packages/shared/package.json must export "./client-routes" pointing to ./dist/contract/client-routes.{js,d.ts}',
    );
  }
  if (!sharedPkg.scripts?.build?.includes("emit-client-routes.ts")) {
    errors.push(
      "packages/shared/package.json build script must run emit-client-routes.ts",
    );
  }
  return {
    name: "client-routes-source",
    detail: "emit script, export, and build hook verified",
    errors,
  };
}

async function checkSharedClientSource() {
  const errors: string[] = [];
  const targets = [
    {
      exportKey: "./client",
      srcPath: "packages/shared/src/client.ts",
      distImport: "./dist/client.js",
      distTypes: "./dist/client.d.ts",
    },
    {
      exportKey: "./markdown",
      srcPath: "packages/shared/src/markdown.ts",
      distImport: "./dist/markdown.js",
      distTypes: "./dist/markdown.d.ts",
    },
  ] as const;
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const sharedPkg = (await Bun.file(
    path.join(ROOT, "packages/shared/package.json"),
  ).json()) as {
    exports?: Record<string, { types?: string; import?: string } | undefined>;
  };
  let totalRuntimeImports = 0;
  for (const target of targets) {
    const file = Bun.file(path.join(ROOT, target.srcPath));
    if (!(await file.exists())) {
      errors.push(`missing ${target.srcPath}`);
      continue;
    }
    const src = await file.text();
    const runtimeImports = transpiler.scanImports(src);
    totalRuntimeImports += runtimeImports.length;
    for (const imp of runtimeImports) {
      errors.push(
        `${target.srcPath}: forbidden runtime import "${imp.path}" (${imp.kind}); only "import type" is allowed`,
      );
    }
    const zodImportMatches = [
      ...src.matchAll(
        /(?:from|import|require\s*\()\s*["'](zod(?:\/[^"']*)?)["']/gu,
      ),
    ];
    for (const match of zodImportMatches) {
      errors.push(`${target.srcPath}: forbidden zod import "${match[1]}"`);
    }
    const pkgExport = sharedPkg.exports?.[target.exportKey];
    if (
      pkgExport?.import !== target.distImport ||
      pkgExport?.types !== target.distTypes
    ) {
      errors.push(
        `packages/shared/package.json must export "${target.exportKey}" pointing to ${target.distImport.replace(/\.js$/u, ".{js,d.ts}")}`,
      );
    }
  }
  return {
    name: "shared-client-zero-runtime-imports",
    detail: `${targets.map((t) => t.srcPath).join(", ")} have ${totalRuntimeImports} runtime imports, 0 zod imports, exports verified`,
    errors,
  };
}

function registerWorkspaceSrcPlugin() {
  const resolvedWorkspacePaths: string[] = [];
  const distLoadedPaths: string[] = [];
  Bun.plugin({
    name: "arch-guard-workspace-src",
    setup(build) {
      build.onResolve({ filter: /^@okf-kb\//u }, (args) => {
        const target = WORKSPACE_SRC_MAP[args.path];
        if (!target) return undefined;
        resolvedWorkspacePaths.push(target);
        return { path: target };
      });
      build.onLoad({ filter: WORKSPACE_DIST_RE }, (args) => {
        distLoadedPaths.push(args.path);
        return undefined;
      });
    },
  });
  return { resolvedWorkspacePaths, distLoadedPaths };
}

async function checkClientRoutesArtifacts() {
  const errors: string[] = [];
  const { distLoadedPaths } = registerWorkspaceSrcPlugin();
  const serverDir = path.join(ROOT, "apps/server");
  const [contractMod, openapiPkg, serverPkg] = await Promise.all([
    import("../packages/shared/src/contract/index.ts"),
    import(Bun.resolveSync("@orpc/openapi", serverDir)) as Promise<{
      getOpenAPIMeta: (proc: unknown) => OpenApiMetaLike | undefined;
    }>,
    import(Bun.resolveSync("@orpc/server", serverDir)) as Promise<{
      walkProcedureContractsSync: (
        router: unknown,
        cb: (proc: unknown, path: readonly string[]) => void,
      ) => readonly { path: readonly string[] }[];
    }>,
  ]);
  if (distLoadedPaths.length > 0) {
    errors.push(
      `workspace imports loaded from dist/: ${[...new Set(distLoadedPaths)].join(", ")}`,
    );
  }

  const expectedClientCodec = new Map<string, JsonRecord>();
  serverPkg.walkProcedureContractsSync(
    contractMod.clientContract,
    (proc, segs) => {
      expectedClientCodec.set(
        segs.join("."),
        normalizeCodecMeta(openapiPkg.getOpenAPIMeta(proc)),
      );
    },
  );
  const expectedChatPath = contractMod.NATIVE_VERSIONED_OPERATIONS.find(
    (op) => op.operationId === "retrieval.chat",
  )?.path;

  const parts: string[] = [];
  const emittedFile = Bun.file(
    path.join(ROOT, "packages/shared/dist/contract/client-routes.js"),
  );
  if (!(await emittedFile.exists())) {
    errors.push(
      "missing built artifact packages/shared/dist/contract/client-routes.js (run bun run build first)",
    );
  } else {
    const src = await emittedFile.text();
    const match =
      /^export const clientContractRoutes = (\{[\s\S]*\});\nexport const CHAT_PATH = ("(?:\\.|[^"\\])*");\n$/u.exec(
        src,
      );
    if (!match) {
      errors.push(
        "packages/shared/dist/contract/client-routes.js must contain only static clientContractRoutes and CHAT_PATH JSON exports with zero imports",
      );
    } else {
      const actualRoutes = JSON.parse(match[1]!) as unknown;
      const actualChatPath = JSON.parse(match[2]!) as unknown;
      if (actualChatPath !== expectedChatPath) {
        errors.push(
          `client-routes CHAT_PATH mismatch: expected ${JSON.stringify(expectedChatPath)}, found ${JSON.stringify(actualChatPath)}`,
        );
      }
      const actualCodec = new Map<string, JsonRecord>();
      const walkEmitted = (node: unknown, segs: string[]) => {
        if (!isRecord(node)) {
          errors.push(
            `client-routes invalid non-object node at ${segs.join(".") || "<root>"}`,
          );
          return;
        }
        if ("~orpc" in node) {
          const segName = segs.join(".");
          const orpc = node["~orpc"];
          if (
            !isRecord(orpc) ||
            !isRecord(orpc.errorMap) ||
            !isRecord(orpc.meta) ||
            (orpc.inputSchemas !== undefined &&
              !Array.isArray(orpc.inputSchemas)) ||
            (orpc.outputSchemas !== undefined &&
              !Array.isArray(orpc.outputSchemas))
          ) {
            errors.push(
              `client-routes leaf "${segName}" does not satisfy ProcedureContract shape`,
            );
            return;
          }
          if (
            orpc.inputSchemas !== undefined ||
            orpc.outputSchemas !== undefined
          ) {
            errors.push(
              `client-routes leaf "${segName}" must not include runtime schemas`,
            );
          }
          const extraMetaKeys = Object.keys(orpc.meta).filter(
            (k) => k !== "~openapi",
          );
          if (extraMetaKeys.length > 0) {
            errors.push(
              `client-routes leaf "${segName}" has unexpected meta keys: ${extraMetaKeys.join(", ")}`,
            );
          }
          const oa = isRecord(orpc.meta["~openapi"])
            ? orpc.meta["~openapi"]
            : {};
          const extraOpenApiKeys = Object.keys(oa).filter(
            (k) => !(CODEC_OPENAPI_KEYS as readonly string[]).includes(k),
          );
          if (extraOpenApiKeys.length > 0) {
            errors.push(
              `client-routes leaf "${segName}" leaked non-codec OpenAPI keys: ${extraOpenApiKeys.join(", ")}`,
            );
          }
          actualCodec.set(segName, normalizeCodecMeta(oa));
          return;
        }
        for (const [k, v] of Object.entries(node)) walkEmitted(v, [...segs, k]);
      };
      walkEmitted(actualRoutes, []);
      if (actualCodec.size !== EXPECTED_CLIENT_COUNT) {
        errors.push(
          `expected ${EXPECTED_CLIENT_COUNT} client-routes procedures, found ${actualCodec.size}`,
        );
      }
      errors.push(
        ...diffSets(
          new Set(expectedClientCodec.keys()),
          new Set(actualCodec.keys()),
          "clientContract",
          "client-routes.js",
          "client-routes-keys",
        ),
      );
      for (const [segName, expMeta] of expectedClientCodec) {
        const actMeta = actualCodec.get(segName);
        if (!actMeta) continue;
        const expJson = JSON.stringify(expMeta);
        const actJson = JSON.stringify(actMeta);
        if (expJson !== actJson) {
          errors.push(
            `client-routes codec metadata mismatch for "${segName}": expected ${expJson}, found ${actJson}`,
          );
        }
      }
      parts.push(`${actualCodec.size} routes matched`);
    }
  }

  for (const distPath of [
    "packages/shared/dist/client.js",
    "packages/shared/dist/markdown.js",
  ]) {
    const distFile = Bun.file(path.join(ROOT, distPath));
    if (!(await distFile.exists())) {
      errors.push(
        `missing built artifact ${distPath} (run bun run build first)`,
      );
      continue;
    }
    const distSrc = await distFile.text();
    const distImports = new Bun.Transpiler({ loader: "js" }).scanImports(
      distSrc,
    );
    for (const imp of distImports) {
      errors.push(
        `${distPath}: forbidden runtime import "${imp.path}" (${imp.kind})`,
      );
    }
    parts.push(`${distPath} (0 runtime imports)`);
  }

  const indexHtmlFile = Bun.file(path.join(ROOT, "apps/web/dist/index.html"));
  if (!(await indexHtmlFile.exists())) {
    errors.push(
      "missing built artifact apps/web/dist/index.html (run bun run build first)",
    );
  } else {
    const html = await indexHtmlFile.text();
    const initialRefs = [
      ...html.matchAll(/<script\b[^>]*\bsrc="([^"]+\.js)"[^>]*>/giu),
      ...html.matchAll(
        /<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+\.js)"[^>]*>/giu,
      ),
    ].map((m) => m[1]!.replace(/^\/+/u, ""));
    const jsTranspiler = new Bun.Transpiler({ loader: "js" });
    const distDir = path.join(ROOT, "apps/web/dist");
    const visited = new Set<string>();
    const queue = [...initialRefs];
    while (queue.length > 0) {
      const rel = queue.shift()!;
      if (visited.has(rel)) continue;
      visited.add(rel);
      const abs = path.resolve(distDir, rel);
      const chunkFile = Bun.file(abs);
      if (!(await chunkFile.exists())) {
        errors.push(`apps/web/dist initial chunk missing: ${rel}`);
        continue;
      }
      if (/zod/iu.test(path.basename(rel))) {
        errors.push(
          `apps/web/dist initial JS graph includes zod chunk: ${rel}`,
        );
      }
      const code = await chunkFile.text();
      if (ZOD_RUNTIME_RE.test(code)) {
        errors.push(
          `apps/web/dist initial JS chunk contains Zod runtime code: ${rel}`,
        );
      }
      for (const imp of jsTranspiler.scanImports(code)) {
        if (
          (imp.kind === "import-statement" || imp.kind === "require-call") &&
          imp.path.startsWith(".")
        ) {
          const nextRel = path.relative(
            distDir,
            path.resolve(path.dirname(abs), imp.path),
          );
          if (!visited.has(nextRel)) queue.push(nextRel);
        }
      }
    }
    parts.push(`${visited.size} initial web chunks checked (0 zod)`);
  }

  return {
    name: "client-routes-artifacts-zero-zod",
    detail: parts.join(", "),
    errors,
  };
}

async function checkOpenApiRouteParity() {
  const errors: string[] = [];
  const { resolvedWorkspacePaths, distLoadedPaths } =
    registerWorkspaceSrcPlugin();

  const serverDir = path.join(ROOT, "apps/server");
  const [
    appMod,
    configMod,
    openapiMod,
    contractRouterMod,
    orpcHandlerMod,
    contractMod,
    openapiPkg,
    serverPkg,
    zodPkg,
  ] = await Promise.all([
    import("../apps/server/src/app.ts"),
    import("../apps/server/src/config.ts"),
    import("../apps/server/src/openapi.ts"),
    import("../apps/server/src/orpc/contract-router.ts"),
    import("../apps/server/src/orpc/handler.ts"),
    import("../packages/shared/src/contract/index.ts"),
    import(Bun.resolveSync("@orpc/openapi", serverDir)) as Promise<{
      getOpenAPIMeta: (proc: unknown) => OpenApiMetaLike | undefined;
    }>,
    import(Bun.resolveSync("@orpc/server", serverDir)) as Promise<{
      walkProcedureContractsSync: (
        router: unknown,
        cb: (proc: unknown, path: readonly string[]) => void,
      ) => readonly { path: readonly string[] }[];
      resolveContractedProcedure: (
        router: unknown,
        contract: unknown,
        path: readonly string[],
      ) => Promise<unknown>;
    }>,
    import(Bun.resolveSync("@orpc/zod", serverDir)) as Promise<{
      ZodToJsonSchemaConverter: new (options: {
        cache: boolean;
        unrepresentable: "throw";
      }) => {
        convert: (
          schema: unknown,
          strategy: "input" | "output",
        ) => [unknown, boolean];
      };
    }>,
  ]);

  if (resolvedWorkspacePaths.length === 0) {
    errors.push(
      "workspace source plugin did not intercept any @okf-kb/* imports",
    );
  }
  const distResolutions = resolvedWorkspacePaths.filter((p) =>
    p.includes(`${path.sep}dist${path.sep}`),
  );
  if (distResolutions.length > 0) {
    errors.push(
      `workspace imports resolved to dist/: ${[...new Set(distResolutions)].join(", ")}`,
    );
  }
  if (distLoadedPaths.length > 0) {
    errors.push(
      `workspace imports loaded from dist/: ${[...new Set(distLoadedPaths)].join(", ")}`,
    );
  }

  const orpcStatusMap = contractMod.ORPC_ERROR_STATUSES as Readonly<
    Record<string, number>
  >;
  const schemaConverter = new zodPkg.ZodToJsonSchemaConverter({
    cache: true,
    unrepresentable: "throw",
  });
  const walkContract = (router: unknown, label: string): ContractEntry[] => {
    const entries: ContractEntry[] = [];
    serverPkg.walkProcedureContractsSync(router, (proc, segs) => {
      const meta = openapiPkg.getOpenAPIMeta(proc);
      const segName = segs.join(".");
      if (!meta?.path || !meta.method) {
        errors.push(
          `${label} procedure "${segName}" missing OpenAPI method/path`,
        );
        return;
      }
      const method = meta.method.toUpperCase();
      const routePath = joinHttpPath(meta.prefix, meta.path);
      const rawOrpc = isRecord(proc) ? proc["~orpc"] : undefined;
      const declaredStatuses: string[] = [];
      if (meta.outputStructure === "detailed") {
        const outputSchemas =
          isRecord(rawOrpc) && Array.isArray(rawOrpc.outputSchemas)
            ? rawOrpc.outputSchemas
            : isRecord(rawOrpc) && rawOrpc.outputSchema !== undefined
              ? [rawOrpc.outputSchema]
              : [];
        const detailedStatuses = extractDetailedOutputStatuses(
          outputSchemas,
          (schema) => schemaConverter.convert(schema, "output"),
        );
        if (detailedStatuses.length === 0) {
          errors.push(
            `${label} detailed procedure "${segName}" (${method} ${routePath}) must declare concrete numeric status literals in its output schema`,
          );
        } else {
          declaredStatuses.push(...detailedStatuses);
        }
      } else {
        declaredStatuses.push(String(meta.successStatus ?? 200));
      }
      const errMap =
        isRecord(rawOrpc) && isRecord(rawOrpc.errorMap)
          ? rawOrpc.errorMap
          : undefined;
      if (errMap) {
        for (const code of Object.keys(errMap)) {
          const statusNum = orpcStatusMap[code];
          if (statusNum === undefined) {
            errors.push(
              `${label} procedure "${segName}" uses unmapped error code "${code}"`,
            );
          } else {
            declaredStatuses.push(String(statusNum));
          }
        }
      }
      entries.push({
        segs: segName,
        key: `${method} ${routePath}`,
        method,
        routePath,
        operationId: meta.operationId ?? segName,
        declaredStatuses,
      });
    });
    return entries;
  };

  const orpcEntries = walkContract(contractMod.orpcContract, "orpcContract");
  const cachedEntries = walkContract(
    contractMod.cachedKbReadContract,
    "cachedKbReadContract",
  );
  const clientEntries = walkContract(
    contractMod.clientContract,
    "clientContract",
  );

  if (orpcEntries.length !== EXPECTED_ORPC_COUNT) {
    errors.push(
      `expected ${EXPECTED_ORPC_COUNT} orpcContract procedures, found ${orpcEntries.length}`,
    );
  }
  if (cachedEntries.length !== EXPECTED_CACHED_COUNT) {
    errors.push(
      `expected ${EXPECTED_CACHED_COUNT} cachedKbReadContract procedures, found ${cachedEntries.length}`,
    );
  }
  if (clientEntries.length !== EXPECTED_CLIENT_COUNT) {
    errors.push(
      `expected ${EXPECTED_CLIENT_COUNT} clientContract procedures, found ${clientEntries.length}`,
    );
  }
  if (
    contractMod.NATIVE_VERSIONED_OPERATIONS.length !==
    EXPECTED_NATIVE_VERSIONED_COUNT
  ) {
    errors.push(
      `expected ${EXPECTED_NATIVE_VERSIONED_COUNT} NATIVE_VERSIONED_OPERATIONS, found ${contractMod.NATIVE_VERSIONED_OPERATIONS.length}`,
    );
  }

  const cachedNativeOps = contractMod.NATIVE_VERSIONED_OPERATIONS.filter((op) =>
    Boolean(op.cachedContractKey),
  );
  const nonCachedNativeVersionedOps =
    contractMod.NATIVE_VERSIONED_OPERATIONS.filter(
      (op) => !op.cachedContractKey,
    );

  if (cachedNativeOps.length !== EXPECTED_CACHED_COUNT) {
    errors.push(
      `expected ${EXPECTED_CACHED_COUNT} cached NATIVE_VERSIONED_OPERATIONS, found ${cachedNativeOps.length}`,
    );
  }
  if (
    nonCachedNativeVersionedOps.length !==
    EXPECTED_NON_CACHED_NATIVE_VERSIONED_COUNT
  ) {
    errors.push(
      `expected ${EXPECTED_NON_CACHED_NATIVE_VERSIONED_COUNT} non-cached NATIVE_VERSIONED_OPERATIONS, found ${nonCachedNativeVersionedOps.length}`,
    );
  }

  errors.push(
    ...diffSets(
      new Set([...orpcEntries, ...cachedEntries].map((e) => e.key)),
      new Set(clientEntries.map((e) => e.key)),
      "orpcContract+cachedKbReadContract",
      "clientContract",
      "client-contract-parity",
    ),
    ...diffSets(
      new Set(cachedEntries.map((e) => `${e.key} (${e.operationId})`)),
      new Set(
        cachedNativeOps.map(
          (op) => `${op.method} ${op.path} (${op.operationId})`,
        ),
      ),
      "cachedKbReadContract",
      "NATIVE_VERSIONED_OPERATIONS(cached)",
      "cached-read-parity",
    ),
  );

  const versionedTotal =
    clientEntries.length + nonCachedNativeVersionedOps.length;
  if (versionedTotal !== EXPECTED_VERSIONED_TOTAL) {
    errors.push(
      `expected ${EXPECTED_VERSIONED_TOTAL} versioned operations, found ${versionedTotal}`,
    );
  }

  const [publicOrpcCheck, protectedOrpcCheck] = await Promise.all([
    verifyConcreteOrpcRouter({
      contract: contractRouterMod.publicOrpcContract,
      router: contractRouterMod.publicOrpcRouter,
      expectedCount: EXPECTED_PUBLIC_ORPC_COUNT,
      label: "publicOrpc",
      enumerateImplementedProceduresAsync:
        orpcHandlerMod.enumerateImplementedProceduresAsync,
      walkProcedureContractsSync: serverPkg.walkProcedureContractsSync,
      resolveContractedProcedure: serverPkg.resolveContractedProcedure,
      getOpenAPIMeta: openapiPkg.getOpenAPIMeta,
    }),
    verifyConcreteOrpcRouter({
      contract: contractRouterMod.protectedOrpcContract,
      router: contractRouterMod.protectedOrpcRouter,
      expectedCount: EXPECTED_PROTECTED_ORPC_COUNT,
      label: "protectedOrpc",
      enumerateImplementedProceduresAsync:
        orpcHandlerMod.enumerateImplementedProceduresAsync,
      walkProcedureContractsSync: serverPkg.walkProcedureContractsSync,
      resolveContractedProcedure: serverPkg.resolveContractedProcedure,
      getOpenAPIMeta: openapiPkg.getOpenAPIMeta,
    }),
  ]);
  errors.push(...publicOrpcCheck.errors, ...protectedOrpcCheck.errors);

  errors.push(
    ...diffSets(
      publicOrpcCheck.concreteKeys,
      EXPECTED_PUBLIC_ORPC_ROUTES,
      "publicOrpcRouter",
      "EXPECTED_PUBLIC_ORPC_ROUTES",
      "public-orpc-routes",
    ),
  );

  const publicProtectedOverlap = [...publicOrpcCheck.concreteKeys]
    .filter((key) => protectedOrpcCheck.concreteKeys.has(key))
    .sort();
  if (publicProtectedOverlap.length > 0) {
    errors.push(
      `overlap between publicOrpcRouter and protectedOrpcRouter (${publicProtectedOverlap.length}): ${publicProtectedOverlap.join(", ")}`,
    );
  }

  const allConcreteOrpcKeys = new Set([
    ...publicOrpcCheck.concreteKeys,
    ...protectedOrpcCheck.concreteKeys,
  ]);
  if (allConcreteOrpcKeys.size !== EXPECTED_ORPC_COUNT) {
    errors.push(
      `expected ${EXPECTED_ORPC_COUNT} combined concrete oRPC procedures (6 public + 138 protected), found ${allConcreteOrpcKeys.size}`,
    );
  }
  errors.push(
    ...diffSets(
      allConcreteOrpcKeys,
      new Set(orpcEntries.map((e) => e.key)),
      "public+protected-orpc-routers",
      "orpcContract",
      "full-orpc-parity",
    ),
  );

  const expectedHonoV1Set = new Set<string>();
  const publicNativeV1Ops = new Set<string>();
  const protectedNativeV1Ops = new Set<string>();
  for (const op of contractMod.NATIVE_VERSIONED_OPERATIONS) {
    const key = `${op.method} ${op.path}`;
    if (expectedHonoV1Set.has(key)) {
      errors.push(`duplicate native v1 route ${key}`);
    }
    expectedHonoV1Set.add(key);
    if (op.public || Boolean(op.security)) {
      publicNativeV1Ops.add(key);
    } else {
      protectedNativeV1Ops.add(key);
    }
  }
  if (expectedHonoV1Set.size !== EXPECTED_NATIVE_VERSIONED_COUNT) {
    errors.push(
      `expected ${EXPECTED_NATIVE_VERSIONED_COUNT} native v1 operations, found ${expectedHonoV1Set.size}`,
    );
  }

  const orpcHonoOverlap = [...allConcreteOrpcKeys]
    .filter((key) => expectedHonoV1Set.has(key))
    .sort();
  if (orpcHonoOverlap.length > 0) {
    errors.push(
      `overlap between concrete oRPC and native v1 routes (${orpcHonoOverlap.length}): ${orpcHonoOverlap.join(", ")}`,
    );
  }

  const partitionedV1Set = new Set([
    ...allConcreteOrpcKeys,
    ...expectedHonoV1Set,
  ]);
  if (partitionedV1Set.size !== EXPECTED_VERSIONED_TOTAL) {
    errors.push(
      `expected ${EXPECTED_VERSIONED_TOTAL} partitioned v1 routes (144 orpc + 8 native), found ${partitionedV1Set.size}`,
    );
  }

  const expectedPublicV1Ops = EXPECTED_PUBLIC_V1_ROUTES;
  const expectedProtectedV1Ops = new Set(
    [...partitionedV1Set].filter((key) => !expectedPublicV1Ops.has(key)),
  );
  const derivedPublicV1Ops = new Set([
    ...publicOrpcCheck.concreteKeys,
    ...publicNativeV1Ops,
  ]);
  const derivedProtectedV1Ops = new Set([
    ...protectedOrpcCheck.concreteKeys,
    ...protectedNativeV1Ops,
  ]);
  errors.push(
    ...diffSets(
      derivedPublicV1Ops,
      expectedPublicV1Ops,
      "derived-public-v1",
      "EXPECTED_PUBLIC_V1_ROUTES",
      "public-v1-partition",
    ),
    ...diffSets(
      derivedProtectedV1Ops,
      expectedProtectedV1Ops,
      "derived-protected-v1",
      "expected-protected-v1",
      "protected-v1-partition",
    ),
  );
  if (expectedPublicV1Ops.size !== EXPECTED_PUBLIC_V1_COUNT) {
    errors.push(
      `expected ${EXPECTED_PUBLIC_V1_COUNT} public v1 routes (6 public auth + 1 webhook), found ${expectedPublicV1Ops.size}`,
    );
  }
  if (expectedProtectedV1Ops.size !== EXPECTED_PROTECTED_V1_COUNT) {
    errors.push(
      `expected ${EXPECTED_PROTECTED_V1_COUNT} protected v1 routes (138 protected oRPC + 7 protected native), found ${expectedProtectedV1Ops.size}`,
    );
  }

  const docsHtml = openapiMod.renderOpenApiDocsHtml();
  if (!docsHtml.includes("/openapi.json")) {
    errors.push("renderOpenApiDocsHtml() must reference /openapi.json");
  }
  if (!docsHtml.includes('redirect: "error"')) {
    errors.push('renderOpenApiDocsHtml() must set redirect: "error"');
  }
  if (!docsHtml.includes("resolved.href")) {
    errors.push("renderOpenApiDocsHtml() must fetch resolved.href");
  }
  if (docsHtml.includes("innerHTML")) {
    errors.push("renderOpenApiDocsHtml() must not use innerHTML");
  }
  if (docsHtml.includes("okf_dev_local_key")) {
    errors.push("renderOpenApiDocsHtml() must not embed okf_dev_local_key");
  }

  let schemaCount = 0;
  let liveOrpcCount = 0;
  let liveNativeV1Count = 0;
  let unversionedWithMetrics = 0;
  let unversionedWithoutMetrics = 0;

  for (const metricsEnabled of [true, false]) {
    const modeLabel = `metricsEnabled=${String(metricsEnabled)}`;
    const expectedTotal = metricsEnabled
      ? EXPECTED_TOTAL_WITH_METRICS
      : EXPECTED_TOTAL_WITHOUT_METRICS;

    const deps: HttpAppAssemblyDeps = {
      config: configMod.loadConfig({
        DATABASE_URL: "postgres://localhost:5432/arch_guard",
        METRICS_ENABLED: String(metricsEnabled),
      }),
      logger: stubService(),
      metrics: stubService(),
      db: stubService(),
      authService: stubService(),
      objectStore: stubService(),
      jobQueue: {
        pingRedis: async () => ({ ok: true, configured: false }),
        getRedisClient: () => null,
      },
      kbService: stubService(),
      chatService: stubService(),
      syncService: stubService(),
    };
    const app = appMod.assembleHttpApp(deps);

    const liveCheck = validateLiveRoutes(app.routes, modeLabel, {
      isOrpcMountHandler: orpcHandlerMod.isOrpcMountHandler,
      expectedOrpcOps: allConcreteOrpcKeys,
      expectedHonoV1Ops: expectedHonoV1Set,
      expectedPublicV1Ops,
      expectedProtectedV1Ops,
    });
    errors.push(...liveCheck.errors);

    const liveHonoV1Ops = new Set(
      [...liveCheck.liveHonoOps].filter((key) => key.includes(" /api/v1/")),
    );
    if (liveCheck.liveOrpcOps.size !== EXPECTED_ORPC_COUNT) {
      errors.push(
        `${modeLabel}: expected ${EXPECTED_ORPC_COUNT} live oRPC routes on app, found ${liveCheck.liveOrpcOps.size}`,
      );
    }
    if (liveHonoV1Ops.size !== EXPECTED_NATIVE_VERSIONED_COUNT) {
      errors.push(
        `${modeLabel}: expected ${EXPECTED_NATIVE_VERSIONED_COUNT} live native v1 routes on app, found ${liveHonoV1Ops.size}`,
      );
    }
    if (metricsEnabled) {
      liveOrpcCount = liveCheck.liveOrpcOps.size;
      liveNativeV1Count = liveHonoV1Ops.size;
    }

    const liveV1Set = new Set(
      [...liveCheck.liveSet].filter((key) => key.includes(" /api/v1/")),
    );
    if (liveV1Set.size !== EXPECTED_VERSIONED_TOTAL) {
      errors.push(
        `${modeLabel}: expected ${EXPECTED_VERSIONED_TOTAL} live v1 routes, found ${liveV1Set.size}`,
      );
    }
    errors.push(
      ...diffSets(
        liveV1Set,
        partitionedV1Set,
        "live-v1",
        "144-orpc+8-native",
        modeLabel,
      ),
    );

    const unversionedOps = contractMod.NATIVE_UNVERSIONED_OPERATIONS.filter(
      (op) => metricsEnabled || !op.requiresMetrics,
    );
    if (metricsEnabled) unversionedWithMetrics = unversionedOps.length;
    else unversionedWithoutMetrics = unversionedOps.length;
    const combinedKeys = [
      ...clientEntries.map((e) => e.key),
      ...nonCachedNativeVersionedOps.map((op) => `${op.method} ${op.path}`),
      ...unversionedOps.map((op) => `${op.method} ${op.path}`),
    ];

    const contractNativeSet = new Set<string>();
    for (const key of combinedKeys) {
      if (contractNativeSet.has(key)) {
        errors.push(`${modeLabel}: duplicate contract+native route ${key}`);
      }
      contractNativeSet.add(key);
    }

    if (contractNativeSet.size !== expectedTotal) {
      errors.push(
        `${modeLabel}: expected ${expectedTotal} contract+native ops, found ${contractNativeSet.size}`,
      );
    }

    const declaredStatusesByOp = new Map<string, Set<string>>();
    const addDeclaredStatuses = (key: string, statuses: Iterable<string>) => {
      let bucket = declaredStatusesByOp.get(key);
      if (!bucket) {
        bucket = new Set<string>();
        declaredStatusesByOp.set(key, bucket);
      }
      for (const s of statuses) bucket.add(s);
    };
    for (const entry of clientEntries) {
      addDeclaredStatuses(entry.key, entry.declaredStatuses);
    }
    for (const op of [
      ...cachedNativeOps,
      ...nonCachedNativeVersionedOps,
      ...unversionedOps,
    ]) {
      const key = `${op.method} ${op.path}`;
      addDeclaredStatuses(key, Object.keys(op.responses));
      addDeclaredStatuses(
        key,
        (op.errorStatuses ?? []).map((code) => String(orpcStatusMap[code])),
      );
    }

    const doc = await openapiMod.buildOpenApiSpec("http://localhost:3001", {
      metricsEnabled,
    });
    const docCheck = validateOpenApiDocument(doc, {
      modeLabel,
      metricsEnabled,
      expectedTotal,
      liveSet: liveCheck.liveSet,
      contractNativeSet,
      declaredStatusesByOp,
    });
    errors.push(...docCheck.errors);
    if (metricsEnabled) {
      schemaCount = docCheck.schemaCount;
    }
  }

  return {
    name: "openapi-route-parity",
    detail: `${EXPECTED_TOTAL_WITH_METRICS}/${EXPECTED_TOTAL_WITHOUT_METRICS} ops (${liveOrpcCount} orpc live (${publicOrpcCheck.count} public + ${protectedOrpcCheck.count} protected) + ${liveNativeV1Count} native v1 + ${unversionedWithMetrics}/${unversionedWithoutMetrics} unversioned) == live == OpenAPI 3.1.0 (${schemaCount} schemas)`,
    errors,
  };
}

const DEAD_EXPORT_SCAN_DIRS = [
  "apps/web/src",
  "apps/server/src",
  "apps/cli/src",
  "packages/shared/src",
  "packages/okf-core/src",
  "packages/agent-runtime/src",
] as const;
const DEAD_EXPORT_EXTRA_DIRS = [
  "tests",
  "scripts",
  "packages/shared/scripts",
] as const;
const DEAD_EXPORT_EXTRA_FILES = [
  "apps/web/vite.config.ts",
  "apps/server/drizzle.config.ts",
  "e2e.config.ts",
] as const;
const DEAD_EXPORT_ENTRY_FILES = new Set([
  "packages/shared/src/index.ts",
  "packages/shared/src/contract/index.ts",
  "packages/okf-core/src/index.ts",
  "packages/agent-runtime/src/index.ts",
  "apps/server/src/index.ts",
  "apps/server/src/migrate.ts",
  "apps/server/src/import-sqlite.ts",
  "apps/server/src/db/schema/postgres.ts",
  "apps/cli/src/index.ts",
  "apps/web/src/main.tsx",
]);
const DEAD_EXPORT_WORKSPACE_MAP: Readonly<Record<string, string | null>> = {
  "@okf-kb/shared": "packages/shared/src/index.ts",
  "@okf-kb/shared/okf": "packages/shared/src/okf.ts",
  "@okf-kb/shared/client": "packages/shared/src/client.ts",
  "@okf-kb/shared/markdown": "packages/shared/src/markdown.ts",
  "@okf-kb/shared/contract": "packages/shared/src/contract/index.ts",
  "@okf-kb/shared/client-routes": null,
  "@okf-kb/okf-core": "packages/okf-core/src/index.ts",
  "@okf-kb/agent-runtime": "packages/agent-runtime/src/index.ts",
};
const IMPORT_STMT_RE =
  /^import[ \t]+(?:(["'])([^"']+)\1|([^;]*?)[ \t]+from[ \t]+(["'])([^"']+)\4)[ \t]*;?/gmu;
const REEXPORT_STMT_RE =
  /^export[ \t]+(\*(?:[ \t]+as[ \t]+([A-Za-z_$][\w$]*))?|\{([^}]*)\})[ \t]+from[ \t]+(["'])([^"']+)\4[ \t]*;?/gmu;
const LOCAL_EXPORT_CLAUSE_RE =
  /^export[ \t]+\{([^}]*)\}(?![ \t]+from\b)[ \t]*;?/gmu;
const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "delete",
  "void",
  "typeof",
  "yield",
  "await",
  "in",
  "of",
  "instanceof",
  "new",
  "else",
  "do",
]);
const CONTROL_HEADER_KEYWORDS = new Set(["if", "while", "for", "with"]);
const BLOCK_PRECEDING_KEYWORDS = new Set(["else", "do", "try", "finally"]);

interface ParsedImport {
  spec: string;
  defaultLocal?: string;
  namespaceLocal?: string;
  named: Array<{ imported: string; local: string }>;
  sideEffect: boolean;
}

interface ParsedReExport {
  spec: string;
  all: boolean;
  namespaceAs?: string;
  named: Array<{ orig: string; pub: string }>;
}

interface DynamicImportSite {
  spec: string;
  rawEnd: number;
  bodyStart: number;
  bodyEnd: number;
}

interface ParsedModuleInfo {
  path: string;
  raw: string;
  rawExports: Set<string>;
  localExports: Set<string>;
  aliasLocalExports: Set<string>;
  imports: ParsedImport[];
  reExportAll: string[];
  reExportNs: Map<string, string>;
  reExportNamed: Map<string, Array<{ target: string; orig: string }>>;
  dynamicImports: DynamicImportSite[];
  jsNoStatic: string;
  bodyCode: string;
  selfCounts: Map<string, number>;
}

const isIdentStartCode = (code: number) =>
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  code === 95 ||
  code === 36;

const isIdentPartCode = (code: number) =>
  isIdentStartCode(code) || (code >= 48 && code <= 57);

const isWsCode = (code: number) =>
  code === 32 || code === 9 || code === 13 || code === 10;

const isMemberDotBefore = (src: string, idx: number) =>
  idx >= 0 &&
  src.charCodeAt(idx) === 46 &&
  !(
    idx >= 2 &&
    src.charCodeAt(idx - 1) === 46 &&
    src.charCodeAt(idx - 2) === 46
  );

function newlinesBetween(src: string, from: number, to: number): string {
  let nl = 0;
  let p = src.indexOf("\n", from);
  while (p !== -1 && p < to) {
    nl += 1;
    p = src.indexOf("\n", p + 1);
  }
  return nl === 0 ? " " : "\n".repeat(nl);
}

function stripJsLiteralsAndCollectDynamicImports(src: string): {
  code: string;
  dynamicImports: DynamicImportSite[];
} {
  const n = src.length;
  let out = "";
  let keepFrom = 0;
  let i = 0;
  let braceDepth = 0;
  const tplDepths: number[] = [];
  const parenStack: boolean[] = [];
  const controlCloseParens = new Set<number>();
  const braceIsBlockStack: boolean[] = [];
  const blockCloseBraces = new Set<number>();
  const dynamicImports: DynamicImportSite[] = [];

  const blank = (from: number, to: number) => {
    if (from > keepFrom) out += src.slice(keepFrom, from);
    out += newlinesBetween(src, from, to);
    keepFrom = to;
  };

  const prevIdentBefore = (idx: number): string | null => {
    let j = idx - 1;
    while (j >= 0 && isWsCode(src.charCodeAt(j))) j -= 1;
    if (j < 0 || !isIdentPartCode(src.charCodeAt(j))) return null;
    let k = j;
    while (k >= 0 && isIdentPartCode(src.charCodeAt(k))) k -= 1;
    return src.slice(k + 1, j + 1);
  };

  const scanTemplate = (start: number): number => {
    let k = start + 1;
    while (k < n) {
      const ch = src.charCodeAt(k);
      if (ch === 92) {
        k += 2;
        continue;
      }
      if (ch === 96) {
        blank(start, k + 1);
        return k + 1;
      }
      if (ch === 36 && src.charCodeAt(k + 1) === 123) {
        blank(start, k + 2);
        tplDepths.push(braceDepth);
        braceDepth += 1;
        return k + 2;
      }
      k += 1;
    }
    blank(start, n);
    return n;
  };

  const isRegexStart = (idx: number): boolean => {
    let j = idx - 1;
    while (j >= 0 && isWsCode(src.charCodeAt(j))) j -= 1;
    if (j < 0) return true;
    const ch = src.charCodeAt(j);
    if (ch === 41) return controlCloseParens.has(j);
    if (ch === 125) return blockCloseBraces.has(j);
    if (
      ch === 40 ||
      ch === 91 ||
      ch === 123 ||
      ch === 58 ||
      ch === 59 ||
      ch === 44 ||
      ch === 61 ||
      ch === 33 ||
      ch === 63 ||
      ch === 38 ||
      ch === 124 ||
      ch === 43 ||
      ch === 45 ||
      ch === 42 ||
      ch === 37 ||
      ch === 94 ||
      ch === 126 ||
      ch === 60 ||
      ch === 62
    ) {
      return true;
    }
    if (isIdentPartCode(ch)) {
      let k = j;
      while (k >= 0 && isIdentPartCode(src.charCodeAt(k))) k -= 1;
      return REGEX_PRECEDING_KEYWORDS.has(src.slice(k + 1, j + 1));
    }
    return false;
  };

  while (i < n) {
    const c = src.charCodeAt(i);
    if (isIdentStartCode(c)) {
      const start = i;
      i += 1;
      while (i < n && isIdentPartCode(src.charCodeAt(i))) i += 1;
      if (i - start === 6 && c === 105 && src.slice(start, i) === "import") {
        let j = start - 1;
        while (j >= 0 && isWsCode(src.charCodeAt(j))) j -= 1;
        if (j < 0 || src.charCodeAt(j) !== 46) {
          const dynMatch = /^\s*\(\s*(["'])([^"']+)\1\s*\)/u.exec(src.slice(i));
          if (dynMatch) {
            const end = i + dynMatch[0].length;
            const bodyStart = out.length + (start - keepFrom);
            blank(i, end);
            dynamicImports.push({
              spec: dynMatch[2]!,
              rawEnd: end,
              bodyStart,
              bodyEnd: out.length,
            });
            i = end;
            continue;
          }
        }
      }
      continue;
    }
    if (c === 34 || c === 39) {
      const start = i;
      i += 1;
      while (i < n) {
        const ch = src.charCodeAt(i);
        if (ch === 92) {
          i += 2;
          continue;
        }
        if (ch === c || ch === 10) {
          if (ch === c) i += 1;
          break;
        }
        i += 1;
      }
      blank(start, i);
    } else if (c === 96) {
      i = scanTemplate(i);
    } else if (c === 47 && isRegexStart(i)) {
      const start = i;
      i += 1;
      let inClass = false;
      while (i < n) {
        const ch = src.charCodeAt(i);
        if (ch === 92) {
          i += 2;
          continue;
        }
        if (ch === 91) inClass = true;
        else if (ch === 93) inClass = false;
        else if (ch === 47 && !inClass) {
          i += 1;
          break;
        } else if (ch === 10) {
          break;
        }
        i += 1;
      }
      blank(start, i);
    } else if (c === 40) {
      const prevWord = prevIdentBefore(i);
      parenStack.push(
        prevWord !== null && CONTROL_HEADER_KEYWORDS.has(prevWord),
      );
      i += 1;
    } else if (c === 41) {
      if (parenStack.pop()) controlCloseParens.add(i);
      i += 1;
    } else if (c === 123) {
      let j = i - 1;
      while (j >= 0 && isWsCode(src.charCodeAt(j))) j -= 1;
      const prevCh = j >= 0 ? src.charCodeAt(j) : -1;
      const prevWord = prevIdentBefore(i);
      const isBlock =
        j < 0 ||
        prevCh === 41 ||
        prevCh === 59 ||
        prevCh === 123 ||
        prevCh === 125 ||
        (prevWord !== null && BLOCK_PRECEDING_KEYWORDS.has(prevWord));
      braceIsBlockStack.push(isBlock);
      braceDepth += 1;
      i += 1;
    } else if (c === 125) {
      if (
        tplDepths.length > 0 &&
        braceDepth - 1 === tplDepths[tplDepths.length - 1]
      ) {
        tplDepths.pop();
        braceDepth -= 1;
        i = scanTemplate(i);
      } else {
        if (braceIsBlockStack.pop()) blockCloseBraces.add(i);
        braceDepth = braceDepth > 0 ? braceDepth - 1 : 0;
        i += 1;
      }
    } else {
      i += 1;
    }
  }
  if (keepFrom < n) out += src.slice(keepFrom);
  return { code: out, dynamicImports };
}

function parseNameAliasList(
  rawList: string,
): Array<{ orig: string; alias: string }> {
  return rawList.split(",").flatMap((item) => {
    const trimmed = item.trim();
    if (!trimmed) return [];
    const match = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/u.exec(
      trimmed,
    );
    if (!match) return [];
    const orig = match[1]!;
    return [{ orig, alias: match[2] ?? orig }];
  });
}

function splitTopLevelCommas(
  src: string,
  baseOffset = 0,
): Array<{ text: string; start: number; end: number }> {
  const parts: Array<{ text: string; start: number; end: number }> = [];
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let segStart = 0;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src.charCodeAt(i);
    if (ch === 40) paren += 1;
    else if (ch === 41 && paren > 0) paren -= 1;
    else if (ch === 91) bracket += 1;
    else if (ch === 93 && bracket > 0) bracket -= 1;
    else if (ch === 123) brace += 1;
    else if (ch === 125 && brace > 0) brace -= 1;
    else if (ch === 44 && paren === 0 && bracket === 0 && brace === 0) {
      parts.push({
        text: src.slice(segStart, i),
        start: baseOffset + segStart,
        end: baseOffset + i,
      });
      segStart = i + 1;
    }
  }
  parts.push({
    text: src.slice(segStart),
    start: baseOffset + segStart,
    end: baseOffset + src.length,
  });
  return parts;
}

function parseObjectBindingPattern(raw: string): {
  all: boolean;
  keys: string[];
} {
  const keys: string[] = [];
  for (const part of splitTopLevelCommas(raw)) {
    const trimmed = part.text.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("...") || trimmed.startsWith("[")) {
      return { all: true, keys: [] };
    }
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    let eqIdx = -1;
    for (let i = 0; i < trimmed.length; i += 1) {
      const ch = trimmed.charCodeAt(i);
      if (ch === 40) paren += 1;
      else if (ch === 41 && paren > 0) paren -= 1;
      else if (ch === 91) bracket += 1;
      else if (ch === 93 && bracket > 0) bracket -= 1;
      else if (ch === 123) brace += 1;
      else if (ch === 125 && brace > 0) brace -= 1;
      else if (ch === 61 && paren === 0 && bracket === 0 && brace === 0) {
        eqIdx = i;
        break;
      }
    }
    const lhs = (eqIdx === -1 ? trimmed : trimmed.slice(0, eqIdx)).trim();
    let colonIdx = -1;
    paren = 0;
    bracket = 0;
    brace = 0;
    for (let i = 0; i < lhs.length; i += 1) {
      const ch = lhs.charCodeAt(i);
      if (ch === 40) paren += 1;
      else if (ch === 41 && paren > 0) paren -= 1;
      else if (ch === 91) bracket += 1;
      else if (ch === 93 && bracket > 0) bracket -= 1;
      else if (ch === 123) brace += 1;
      else if (ch === 125 && brace > 0) brace -= 1;
      else if (ch === 58 && paren === 0 && bracket === 0 && brace === 0) {
        colonIdx = i;
        break;
      }
    }
    const key = (colonIdx === -1 ? lhs : lhs.slice(0, colonIdx)).trim();
    if (!/^[A-Za-z_$][\w$]*$/u.test(key)) return { all: true, keys: [] };
    keys.push(key);
  }
  return { all: false, keys };
}

function sliceBalancedDelim(
  src: string,
  openIdx: number,
  openCode: number,
  closeCode: number,
): { inner: string; closeIdx: number } {
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src.charCodeAt(i);
    if (ch === openCode) depth += 1;
    else if (ch === closeCode) {
      depth -= 1;
      if (depth === 0) return { inner: src.slice(openIdx + 1, i), closeIdx: i };
    }
  }
  return { inner: src.slice(openIdx + 1), closeIdx: src.length };
}

function sliceEnclosingScope(src: string, startIdx: number): string {
  let depth = 0;
  for (let i = startIdx; i < src.length; i += 1) {
    const ch = src.charCodeAt(i);
    if (ch === 123) depth += 1;
    else if (ch === 125) {
      if (depth === 0) return src.slice(startIdx, i);
      depth -= 1;
    }
  }
  return src.slice(startIdx);
}

function resolveModuleSpecifier(
  fromFile: string,
  spec: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  if (Object.hasOwn(DEAD_EXPORT_WORKSPACE_MAP, spec)) {
    return DEAD_EXPORT_WORKSPACE_MAP[spec] ?? null;
  }
  let base: string;
  if (spec.startsWith("@/")) {
    base = `apps/web/src/${spec.slice(2)}`;
  } else if (spec.startsWith(".")) {
    base = path.posix
      .normalize(path.posix.join(path.posix.dirname(fromFile), spec))
      .replace(/^(packages|apps)\/([^/]+)\/dist\//u, "$1/$2/src/");
  } else {
    return null;
  }
  if (knownFiles.has(base)) return base;
  const noJsExt = base.replace(/\.(?:mjs|cjs|js|jsx)$/u, "");
  for (const candidate of [
    `${noJsExt}.ts`,
    `${noJsExt}.tsx`,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

function countSelfIdentifiers(
  code: string,
  targets: ReadonlySet<string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  if (targets.size === 0) return counts;
  const n = code.length;
  let i = 0;
  while (i < n) {
    if (isIdentStartCode(code.charCodeAt(i))) {
      const start = i;
      i += 1;
      while (i < n && isIdentPartCode(code.charCodeAt(i))) i += 1;
      let prev = start - 1;
      while (prev >= 0 && isWsCode(code.charCodeAt(prev))) prev -= 1;
      if (isMemberDotBefore(code, prev)) continue;
      let next = i;
      while (next < n && isWsCode(code.charCodeAt(next))) next += 1;
      if (
        prev >= 0 &&
        (code.charCodeAt(prev) === 123 || code.charCodeAt(prev) === 44) &&
        code.charCodeAt(next) === 58
      ) {
        continue;
      }
      const id = code.slice(start, i);
      if (targets.has(id)) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    } else {
      i += 1;
    }
  }
  return counts;
}

function scanBindingUsages(
  code: string,
  localName: string,
): { all: boolean; props: Set<string> } {
  const props = new Set<string>();
  const n = code.length;
  const localLen = localName.length;
  const localFirst = localName.charCodeAt(0);
  let all = false;
  let i = 0;
  while (i < n) {
    const ch = code.charCodeAt(i);
    if (isIdentStartCode(ch)) {
      const start = i;
      i += 1;
      while (i < n && isIdentPartCode(code.charCodeAt(i))) i += 1;
      if (
        i - start !== localLen ||
        ch !== localFirst ||
        code.slice(start, i) !== localName
      ) {
        continue;
      }
      let prev = start - 1;
      while (prev >= 0 && isWsCode(code.charCodeAt(prev))) prev -= 1;
      if (isMemberDotBefore(code, prev)) continue;
      let next = i;
      while (next < n && isWsCode(code.charCodeAt(next))) next += 1;
      let dotIdx = -1;
      if (code.charCodeAt(next) === 46 && code.charCodeAt(next + 1) !== 46) {
        dotIdx = next + 1;
      } else if (
        code.charCodeAt(next) === 63 &&
        code.charCodeAt(next + 1) === 46 &&
        code.charCodeAt(next + 2) !== 46
      ) {
        dotIdx = next + 2;
      }
      if (dotIdx !== -1) {
        let pStart = dotIdx;
        while (pStart < n && isWsCode(code.charCodeAt(pStart))) pStart += 1;
        if (isIdentStartCode(code.charCodeAt(pStart))) {
          let pEnd = pStart + 1;
          while (pEnd < n && isIdentPartCode(code.charCodeAt(pEnd))) pEnd += 1;
          props.add(code.slice(pStart, pEnd));
          i = pEnd;
          continue;
        }
      }
      all = true;
      break;
    }
    i += 1;
  }
  return { all, props };
}

function findExportLine(raw: string, name: string): number {
  const lines = raw.split(/\r?\n/u);
  if (name === "default") {
    const idx = lines.findIndex((line) => /\bexport\s+default\b/u.test(line));
    return idx === -1 ? 1 : idx + 1;
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const exportLineRe = new RegExp(`^export\\b.*\\b${escaped}\\b`, "u");
  const wordRe = new RegExp(`\\b${escaped}\\b`, "u");
  const exactIdx = lines.findIndex((line) => exportLineRe.test(line));
  if (exactIdx !== -1) return exactIdx + 1;
  let inExport = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (
      /^export\b/u.test(line) &&
      !/^export\s+(?:type|interface|declare)\b/u.test(line)
    ) {
      inExport = true;
    }
    if (inExport) {
      if (wordRe.test(line)) return i + 1;
      if (/[;=]\s*$/u.test(line) || line.includes("}")) inExport = false;
    }
  }
  return 1;
}

async function checkZeroDeadExports(
  preloadedWeb: ReadonlyArray<{ path: string; text: string }>,
) {
  const webByPath = new Map(preloadedWeb.map((f) => [f.path, f.text]));
  const [scanLists, extraLists, extraExists] = await Promise.all([
    Promise.all(
      DEAD_EXPORT_SCAN_DIRS.map((dir) =>
        dir === "apps/web/src"
          ? Promise.resolve(preloadedWeb.map((f) => f.path))
          : Array.fromAsync(
              new Bun.Glob(`${dir}/**/*.{ts,tsx}`).scan({ cwd: ROOT }),
            ),
      ),
    ),
    Promise.all(
      DEAD_EXPORT_EXTRA_DIRS.map((dir) =>
        Array.fromAsync(
          new Bun.Glob(`${dir}/**/*.{ts,tsx}`).scan({ cwd: ROOT }),
        ),
      ),
    ),
    Promise.all(
      DEAD_EXPORT_EXTRA_FILES.map((fp) =>
        Bun.file(path.join(ROOT, fp)).exists(),
      ),
    ),
  ]);
  const scanSet = new Set(scanLists.flat());
  const corpusFiles = [
    ...new Set([
      ...scanSet,
      ...extraLists.flat(),
      ...DEAD_EXPORT_EXTRA_FILES.filter((_, idx) => extraExists[idx]),
    ]),
  ].sort();
  const knownFiles = new Set(corpusFiles);
  const rawByFile = new Map(
    await Promise.all(
      corpusFiles.map(async (fp): Promise<[string, string]> => [
        fp,
        webByPath.get(fp) ?? (await read(fp)),
      ]),
    ),
  );

  const t0 = performance.now();
  const tsTranspiler = new Bun.Transpiler({
    loader: "ts",
    trimUnusedImports: false,
  });
  const tsxTranspiler = new Bun.Transpiler({
    loader: "tsx",
    trimUnusedImports: false,
  });

  const modules = new Map<string, ParsedModuleInfo>();
  for (const fp of corpusFiles) {
    const raw = rawByFile.get(fp)!;
    const noShebang = raw.replace(/^#![^\n]*/u, "");
    const transpiler = fp.endsWith(".tsx") ? tsxTranspiler : tsTranspiler;
    const rawExports = new Set(transpiler.scan(noShebang).exports);
    const js = transpiler.transformSync(noShebang);
    const imports: ParsedImport[] = [];
    const parsedReExports: ParsedReExport[] = [];
    const aliasLocalExports = new Set<string>();
    const blankSpans: Array<[number, number]> = [];

    for (const m of js.matchAll(IMPORT_STMT_RE)) {
      blankSpans.push([m.index, m.index + m[0].length]);
      if (m[2]) {
        imports.push({ spec: m[2], named: [], sideEffect: true });
        continue;
      }
      const spec = m[5]!;
      let clause = (m[3] ?? "").trim();
      const named: Array<{ imported: string; local: string }> = [];
      let namespaceLocal: string | undefined;
      clause = clause.replace(/\{([^}]*)\}/u, (_full, inner: string) => {
        for (const entry of parseNameAliasList(inner)) {
          named.push({ imported: entry.orig, local: entry.alias });
        }
        return "";
      });
      clause = clause.replace(
        /\*\s+as\s+([A-Za-z_$][\w$]*)/u,
        (_full, ns: string) => {
          namespaceLocal = ns;
          return "";
        },
      );
      const defaultMatch = /([A-Za-z_$][\w$]*)/u.exec(clause);
      imports.push({
        spec,
        defaultLocal: defaultMatch?.[1],
        namespaceLocal,
        named,
        sideEffect: false,
      });
    }

    for (const m of js.matchAll(REEXPORT_STMT_RE)) {
      blankSpans.push([m.index, m.index + m[0].length]);
      const spec = m[5]!;
      if (m[1]!.startsWith("*")) {
        parsedReExports.push({
          spec,
          all: !m[2],
          namespaceAs: m[2],
          named: [],
        });
      } else {
        parsedReExports.push({
          spec,
          all: false,
          named: parseNameAliasList(m[3] ?? "").map((entry) => ({
            orig: entry.orig,
            pub: entry.alias,
          })),
        });
      }
    }

    for (const m of js.matchAll(LOCAL_EXPORT_CLAUSE_RE)) {
      blankSpans.push([m.index, m.index + m[0].length]);
      for (const entry of parseNameAliasList(m[1] ?? "")) {
        if (entry.alias !== entry.orig) aliasLocalExports.add(entry.alias);
      }
    }

    blankSpans.sort((a, b) => a[0] - b[0]);
    let jsNoStatic = "";
    let cursor = 0;
    for (const [start, end] of blankSpans) {
      if (start < cursor) continue;
      jsNoStatic += js.slice(cursor, start);
      jsNoStatic += newlinesBetween(js, start, end);
      cursor = end;
    }
    jsNoStatic += js.slice(cursor);

    const { code: bodyCode, dynamicImports } =
      stripJsLiteralsAndCollectDynamicImports(jsNoStatic);

    const reExportAll: string[] = [];
    const reExportNs = new Map<string, string>();
    const reExportNamed = new Map<
      string,
      Array<{ target: string; orig: string }>
    >();
    const localExports = new Set(rawExports);

    for (const re of parsedReExports) {
      const target = resolveModuleSpecifier(fp, re.spec, knownFiles);
      if (re.all) {
        if (target) reExportAll.push(target);
      } else if (re.namespaceAs) {
        localExports.delete(re.namespaceAs);
        if (target) reExportNs.set(re.namespaceAs, target);
      } else {
        for (const entry of re.named) {
          localExports.delete(entry.pub);
          if (target) {
            const list = reExportNamed.get(entry.pub) ?? [];
            list.push({ target, orig: entry.orig });
            reExportNamed.set(entry.pub, list);
          }
        }
      }
    }

    modules.set(fp, {
      path: fp,
      raw,
      rawExports,
      localExports,
      aliasLocalExports,
      imports,
      reExportAll,
      reExportNs,
      reExportNamed,
      dynamicImports,
      jsNoStatic: dynamicImports.length > 0 ? jsNoStatic : "",
      bodyCode,
      selfCounts: countSelfIdentifiers(bodyCode, localExports),
    });
  }

  const hasExportMemo = new Map<string, boolean>();
  const moduleHasExport = (
    file: string,
    name: string,
    visiting: Set<string>,
  ): boolean => {
    const key = `${file}\0${name}`;
    const cached = hasExportMemo.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return false;
    const mod = modules.get(file);
    if (!mod) return false;
    if (
      mod.localExports.has(name) ||
      mod.reExportNamed.has(name) ||
      mod.reExportNs.has(name)
    ) {
      hasExportMemo.set(key, true);
      return true;
    }
    visiting.add(key);
    const found = mod.reExportAll.some((target) =>
      moduleHasExport(target, name, visiting),
    );
    visiting.delete(key);
    hasExportMemo.set(key, found);
    return found;
  };

  const live = new Set<string>();
  const liveByFile = new Map<string, Set<string>>();
  const allMarked = new Set<string>();
  const sideEffectImported = new Set<string>();

  const markLive = (file: string, name: string) => {
    const key = `${file}\0${name}`;
    if (live.has(key)) return;
    const mod = modules.get(file);
    if (!mod) return;
    live.add(key);
    let bucket = liveByFile.get(file);
    if (!bucket) {
      bucket = new Set<string>();
      liveByFile.set(file, bucket);
    }
    bucket.add(name);
    const namedEdges = mod.reExportNamed.get(name);
    if (namedEdges) {
      for (const edge of namedEdges) markLive(edge.target, edge.orig);
    }
    const nsTarget = mod.reExportNs.get(name);
    if (nsTarget) markAllExportsLive(nsTarget);
    if (!mod.localExports.has(name) && !namedEdges && !nsTarget) {
      for (const target of mod.reExportAll) {
        if (moduleHasExport(target, name, new Set())) {
          markLive(target, name);
        }
      }
    }
  };

  const markAllExportsLive = (file: string) => {
    if (allMarked.has(file)) return;
    allMarked.add(file);
    const mod = modules.get(file);
    if (!mod) return;
    for (const name of mod.localExports) markLive(file, name);
    for (const pub of mod.reExportNamed.keys()) markLive(file, pub);
    for (const ns of mod.reExportNs.keys()) markLive(file, ns);
    for (const target of mod.reExportAll) markAllExportsLive(target);
  };

  for (const mod of modules.values()) {
    for (const imp of mod.imports) {
      const target = resolveModuleSpecifier(mod.path, imp.spec, knownFiles);
      if (!target) continue;
      if (imp.sideEffect) {
        sideEffectImported.add(target);
        continue;
      }
      if (imp.defaultLocal) markLive(target, "default");
      for (const entry of imp.named) markLive(target, entry.imported);
      if (imp.namespaceLocal) {
        const usage = scanBindingUsages(mod.bodyCode, imp.namespaceLocal);
        if (usage.all) markAllExportsLive(target);
        else for (const prop of usage.props) markLive(target, prop);
      }
    }

    const promiseAllBindings = new Map<
      number,
      { lhs: string; scopeStart: number }
    >();
    if (mod.dynamicImports.length > 0) {
      const paRe =
        /\b(?:const|let|var)\s*\[([^\]]*)\]\s*=\s*await\s+Promise\.all\s*\(\s*\[/gu;
      for (const m of mod.bodyCode.matchAll(paRe)) {
        const lhsParts = splitTopLevelCommas(m[1] ?? "");
        const openBracketIdx = m.index + m[0].length - 1;
        const { inner: rhsInner, closeIdx } = sliceBalancedDelim(
          mod.bodyCode,
          openBracketIdx,
          91,
          93,
        );
        const rhsParts = splitTopLevelCommas(rhsInner, openBracketIdx + 1);
        const scopeStart =
          mod.bodyCode.charCodeAt(closeIdx + 1) === 41
            ? closeIdx + 2
            : closeIdx + 1;
        for (let idx = 0; idx < rhsParts.length; idx += 1) {
          const elem = rhsParts[idx]!;
          const elemTrim = elem.text.trim();
          if (!/^\(*\s*import\s*\)*$/u.test(elemTrim)) continue;
          const lhs = lhsParts[idx]?.text.trim() ?? "";
          const dyn = mod.dynamicImports.find(
            (d) => d.bodyStart >= elem.start && d.bodyEnd <= elem.end,
          );
          if (dyn) {
            promiseAllBindings.set(dyn.bodyStart, { lhs, scopeStart });
          }
        }
      }
    }

    const applyObjectBinding = (target: string, rawObj: string) => {
      const parsed = parseObjectBindingPattern(rawObj);
      if (parsed.all) markAllExportsLive(target);
      else for (const key of parsed.keys) markLive(target, key);
    };

    for (const dyn of mod.dynamicImports) {
      const target = resolveModuleSpecifier(mod.path, dyn.spec, knownFiles);
      if (!target) continue;
      const bodyAfter = mod.bodyCode.slice(dyn.bodyEnd);
      const bodyBefore = mod.bodyCode.slice(0, dyn.bodyStart);
      const thenIdxMatch = /^\s*\.then\s*\(/u.exec(bodyAfter);
      if (thenIdxMatch) {
        const openParenIdx = dyn.bodyEnd + thenIdxMatch[0].length - 1;
        const thenArgs = sliceBalancedDelim(
          mod.bodyCode,
          openParenIdx,
          40,
          41,
        ).inner;
        const paramIdent =
          /^\s*(?:async\s*)?(?:\(\s*([A-Za-z_$][\w$]*)\s*\)|([A-Za-z_$][\w$]*))\s*=>/u.exec(
            thenArgs,
          );
        const paramDestr = /^\s*(?:async\s*)?\(\s*\{([^}]*)\}\s*\)\s*=>/u.exec(
          thenArgs,
        );
        if (paramIdent) {
          const pName = paramIdent[1] ?? paramIdent[2]!;
          const bodySlice = thenArgs.slice(paramIdent[0].length);
          const usage = scanBindingUsages(bodySlice, pName);
          if (usage.all) markAllExportsLive(target);
          else for (const prop of usage.props) markLive(target, prop);
        } else if (paramDestr) {
          applyObjectBinding(target, paramDestr[1] ?? "");
        } else {
          markAllExportsLive(target);
        }
        continue;
      }

      const paBinding = promiseAllBindings.get(dyn.bodyStart);
      if (paBinding) {
        if (!paBinding.lhs) continue;
        if (/^[A-Za-z_$][\w$]*$/u.test(paBinding.lhs)) {
          const usage = scanBindingUsages(
            sliceEnclosingScope(mod.bodyCode, paBinding.scopeStart),
            paBinding.lhs,
          );
          if (usage.all) markAllExportsLive(target);
          else for (const prop of usage.props) markLive(target, prop);
        } else if (
          paBinding.lhs.startsWith("{") &&
          paBinding.lhs.endsWith("}")
        ) {
          applyObjectBinding(target, paBinding.lhs.slice(1, -1));
        } else {
          markAllExportsLive(target);
        }
        continue;
      }

      const wrappedAwait = /\(\s*await\s+$/u.test(bodyBefore);
      const afterClose = wrappedAwait
        ? /^\s*\)(.*)$/su.exec(bodyAfter)?.[1]
        : undefined;
      if (afterClose !== undefined) {
        const directPropMatch = /^\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/u.exec(
          afterClose,
        );
        if (directPropMatch) {
          markLive(target, directPropMatch[1]!);
          continue;
        }
        if (/^\s*(?:\?\.)?\s*\[/u.test(afterClose)) {
          markAllExportsLive(target);
          continue;
        }
      }

      const awaitIdentMatch =
        /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:\(\s*)?await\s+$/u.exec(
          bodyBefore,
        );
      if (awaitIdentMatch) {
        const usage = scanBindingUsages(
          sliceEnclosingScope(mod.bodyCode, dyn.bodyEnd),
          awaitIdentMatch[1]!,
        );
        if (usage.all) markAllExportsLive(target);
        else for (const prop of usage.props) markLive(target, prop);
        continue;
      }

      const awaitDestrMatch =
        /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:\(\s*)?await\s+$/u.exec(
          bodyBefore,
        );
      if (awaitDestrMatch) {
        applyObjectBinding(target, awaitDestrMatch[1] ?? "");
        continue;
      }

      const lvMatch = /^\s*,\s*["']([A-Za-z_$][A-Za-z0-9_$]*)["']\s*\)/u.exec(
        mod.jsNoStatic.slice(dyn.rawEnd),
      );
      if (lvMatch && /\blv\s*\(\s*\(\s*\)\s*=>\s*$/u.test(bodyBefore)) {
        markLive(target, lvMatch[1]!);
      } else if (
        /\blazy\s*\(\s*(?:async\s*)?\(\s*\)\s*=>\s*$/u.test(bodyBefore)
      ) {
        markLive(target, "default");
      } else {
        markAllExportsLive(target);
      }
    }
  }

  const errors: string[] = [];
  let totalExports = 0;
  for (const fp of corpusFiles) {
    if (!scanSet.has(fp) || DEAD_EXPORT_ENTRY_FILES.has(fp)) {
      continue;
    }
    const mod = modules.get(fp)!;
    totalExports +=
      mod.localExports.size + mod.reExportNamed.size + mod.reExportNs.size;
    for (const name of mod.localExports) {
      if (live.has(`${fp}\0${name}`)) continue;
      if (
        name !== "default" &&
        (mod.selfCounts.get(name) ?? 0) >
          (mod.aliasLocalExports.has(name) ? 0 : 1)
      ) {
        continue;
      }
      errors.push(
        `${fp}:${findExportLine(mod.raw, name)}: unused dead export "${name}" — delete dead code or remove unused export`,
      );
    }
    for (const pub of mod.reExportNamed.keys()) {
      if (live.has(`${fp}\0${pub}`)) continue;
      errors.push(
        `${fp}:${findExportLine(mod.raw, pub)}: unused dead re-export "${pub}" — delete unused re-export`,
      );
    }
    for (const ns of mod.reExportNs.keys()) {
      if (live.has(`${fp}\0${ns}`)) continue;
      errors.push(
        `${fp}:${findExportLine(mod.raw, ns)}: unused dead re-export "${ns}" — delete unused re-export`,
      );
    }
    if (
      fp.startsWith("apps/web/src/components/") &&
      mod.localExports.size +
        mod.reExportNamed.size +
        mod.reExportNs.size +
        mod.reExportAll.length >
        0 &&
      (liveByFile.get(fp)?.size ?? 0) === 0 &&
      !sideEffectImported.has(fp)
    ) {
      errors.push(
        `${fp}:1: unused dead component file — no exported symbol is consumed outside this file`,
      );
    }
  }

  const ms = Math.round(performance.now() - t0);
  return {
    name: "zero-dead-exports",
    detail: `scanned ${scanSet.size} src files / ${corpusFiles.length} corpus files, ${totalExports} runtime exports (${ms}ms)`,
    errors,
  };
}

if (import.meta.main) {
  const t0 = performance.now();
  const artifactsOnly = process.argv.includes("--artifacts");
  if (artifactsOnly) {
    const r = await checkClientRoutesArtifacts();
    const ms = Math.round(performance.now() - t0);
    if (!r.errors.length) {
      console.log(`[PASS] ${r.name} (${r.detail})`);
      console.log(`arch-guard --artifacts passed: 1/1 rules passed (${ms}ms)`);
      process.exit(0);
    }
    console.error(`[FAIL] ${r.name}`);
    for (const e of r.errors) console.error(`  - ${e}`);
    console.error(`arch-guard --artifacts failed: 1/1 rules failed (${ms}ms)`);
    process.exit(1);
  }
  const web = await Promise.all(
    (await glob("apps/web/src/**/*.{ts,tsx}")).map(async (p) => ({
      path: p,
      text: await read(p),
    })),
  );
  const scan = (re: RegExp, label: string) =>
    web.flatMap((f) =>
      [...f.text.matchAll(re)].map(
        (m) => `${f.path}: forbidden ${label} "${m[1]}"`,
      ),
    );
  const strs = (s: string) =>
    new Set(
      [...s.matchAll(STR_RE)].map((m) => m[1] ?? m[2] ?? "").filter(Boolean),
    );

  const [
    pkg,
    css,
    schema,
    pg,
    pSrc,
    lSrc,
    cfg,
    ex,
    webHtml,
    clientRoutesSource,
    sharedClientSource,
    zeroDeadExports,
    openApiParity,
  ] = await Promise.all([
    Bun.file(path.join(ROOT, "apps/web/package.json")).json() as Promise<
      Record<string, unknown>
    >,
    read("apps/web/src/styles.css"),
    read("apps/server/src/db/schema/postgres.ts"),
    tables("apps/server/migrations/postgres/*.sql"),
    read("packages/shared/src/proposal.ts"),
    read("packages/okf-core/src/linter.ts"),
    read("apps/server/src/config.ts"),
    read(".env.example"),
    read("apps/web/index.html"),
    checkClientRoutesSource(),
    checkSharedClientSource(),
    checkZeroDeadExports(web),
    checkOpenApiRouteParity(),
  ]);

  const radixErrs = scan(RADIX_RE, "Radix import");
  for (const sec of "dependencies devDependencies peerDependencies optionalDependencies".split(
    " ",
  )) {
    const deps = pkg[sec];
    if (deps && typeof deps === "object")
      for (const d of Object.keys(deps))
        if (d === "radix-ui" || d.startsWith("@radix-ui/"))
          radixErrs.push(
            `apps/web/package.json (${sec}): forbidden dependency "${d}"`,
          );
  }

  const cssExp = '@import "@ui-sdk/core/layer.css";';
  const cssL1 = (css.split(/\r?\n/u, 1)[0] ?? "").replace(/^\uFEFF/u, "");
  const sh = strs(
    /export\s+const\s+OKF_LINT_WARNING_CODES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/u.exec(
      pSrc,
    )?.[1] ?? "",
  );
  const co = strs(
    /export\s+type\s+OkfLintWarningCode\s*=\s*([\s\S]*?);/u.exec(lSrc)?.[1] ??
      "",
  );
  const sk = envKeys(cfg);
  const ek = new Set(
    ex
      .split(/\r?\n/u)
      .map((l) => ENV_RE.exec(l)?.[1])
      .filter((k): k is string => Boolean(k)),
  );
  const miss = [...sk].filter((k) => !ek.has(k) && !ENV_ALLOW.has(k)).sort();

  const tsTranspiler = new Bun.Transpiler({ loader: "ts" });
  const tsxTranspiler = new Bun.Transpiler({ loader: "tsx" });
  const webContractErrs = web.flatMap((f) => {
    const transpiler = f.path.endsWith(".tsx") ? tsxTranspiler : tsTranspiler;
    return transpiler
      .scanImports(f.text)
      .filter(
        (imp) =>
          imp.path === "@okf-kb/shared/contract" ||
          imp.path.startsWith("@okf-kb/shared/contract/"),
      )
      .map(
        (imp) =>
          `${f.path}: forbidden runtime import "${imp.path}" (${imp.kind}); use "import type" or "@okf-kb/shared/client-routes"`,
      );
  });
  const requiredBrandTokens = [
    ["--primary", "#256fe8"],
    ["--primary-hover", "#1b5fd6"],
    ["--primary-active", "#174eb5"],
    ["--brand-blue", "#3782ff"],
    ["--ring", "#3782ff"],
    ["--ok-dot", "#00c352"],
    ["--ok", "#007a33"],
    ["--background", "#f2f5fa"],
    ["--sidebar", "#f2f5fa"],
    ["--accent", "#eaf2ff"],
    ["--accent-foreground", "#1a56c4"],
    ["--sidebar-accent", "#1a56c4"],
  ] as const;
  const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  const rootTokens = new Map<string, string>(
    Array.from(cssWithoutComments.matchAll(/:root\s*\{([^}]*)\}/gu)).flatMap(
      (block) =>
        Array.from(
          (block[1] ?? "").matchAll(/--([\w-]+)\s*:\s*([^;}]+)/gu),
        ).map((decl): [string, string] => [
          `--${(decl[1] ?? "").toLowerCase()}`,
          (decl[2] ?? "").trim().toLowerCase(),
        ]),
    ),
  );
  const brandErrs = requiredBrandTokens
    .filter(
      ([token, expected]) => rootTokens.get(token) !== expected.toLowerCase(),
    )
    .map(
      ([token, expected]) =>
        `apps/web/src/styles.css missing locked PayerMax brand token '${token}: ${expected};' (found '${rootTokens.get(token) ?? "missing"}', see DESIGN.md)`,
    );
  const webHtmlWithoutComments = webHtml.replace(/<!--[\s\S]*?-->/gu, "");
  const hasThemeColorMeta = Array.from(
    webHtmlWithoutComments.matchAll(/<meta\b[^>]*>/giu),
  ).some(
    ([tag]) =>
      /(?<![\w-])name\s*=\s*(["'])theme-color\1/iu.test(tag) &&
      /(?<![\w-])content\s*=\s*(["'])#f2f5fa\1/iu.test(tag),
  );
  if (!hasThemeColorMeta) {
    brandErrs.push(
      'apps/web/index.html must keep <meta name="theme-color" content="#F2F5FA" />',
    );
  }
  const brandEmblemFile = web.find(
    (f) => f.path === "apps/web/src/components/BrandEmblem.tsx",
  );
  if (!brandEmblemFile) {
    brandErrs.push("missing apps/web/src/components/BrandEmblem.tsx");
  } else if (/<img\b/iu.test(brandEmblemFile.text)) {
    brandErrs.push(
      "apps/web/src/components/BrandEmblem.tsx must use inline SVG, not <img>",
    );
  }

  const results = [
    {
      name: "zero-radix",
      detail: `scanned ${web.length} web files + apps/web/package.json`,
      errors: radixErrs,
    },
    {
      name: "ui-sdk-css-layer",
      detail: "verified line 1 of apps/web/src/styles.css",
      errors:
        cssL1 === cssExp
          ? []
          : [`apps/web/src/styles.css:1 must be '${cssExp}', found '${cssL1}'`],
    },
    {
      name: "brand-theme-tokens",
      detail: `verified ${requiredBrandTokens.length} locked PayerMax tokens + inline SVG BrandEmblem`,
      errors: brandErrs,
    },
    {
      name: "web-server-boundary",
      detail: `scanned ${web.length} web files`,
      errors: scan(SERVER_RE, "server import"),
    },
    {
      name: "web-contract-type-only",
      detail: `scanned ${web.length} web files`,
      errors: webContractErrs,
    },
    clientRoutesSource,
    sharedClientSource,
    zeroDeadExports,
    parity(
      "migration-table-parity",
      new Set([...schema.matchAll(/pgTable\(\s*"(\w+)"/gu)].map((m) => m[1]!)),
      pg,
      "postgres schema",
      "postgres migrations",
      "tables",
    ),
    parity(
      "okf-lint-code-parity",
      sh,
      co,
      "packages/shared/src/proposal.ts",
      "packages/okf-core/src/linter.ts",
      "codes",
    ),
    {
      name: "env-example-parity",
      detail: `${sk.size} schema keys checked against ${ek.size} .env.example keys`,
      errors: [
        ...(!sk.size
          ? ["failed to parse EnvSchema keys from apps/server/src/config.ts"]
          : []),
        ...(!ek.size ? ["failed to parse env keys from .env.example"] : []),
        ...(miss.length
          ? [`EnvSchema keys missing from .env.example: ${miss.join(", ")}`]
          : []),
      ],
    },
    openApiParity,
  ];

  const ms = Math.round(performance.now() - t0);
  for (const r of results) {
    if (!r.errors.length) console.log(`[PASS] ${r.name} (${r.detail})`);
    else {
      console.error(`[FAIL] ${r.name}`);
      for (const e of r.errors) console.error(`  - ${e}`);
    }
  }
  const failed = results.filter((r) => r.errors.length > 0).length;
  if (failed) {
    console.error(
      `arch-guard failed: ${failed}/${results.length} rules failed (${ms}ms)`,
    );
    process.exit(1);
  }
  console.log(
    `arch-guard passed: ${results.length}/${results.length} rules passed (${ms}ms)`,
  );
}
