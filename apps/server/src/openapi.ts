import { StandardErrorEnvelopeSchema } from "@okf-kb/shared";
import {
  clientContract,
  NATIVE_UNVERSIONED_OPERATIONS,
  NATIVE_VERSIONED_OPERATIONS,
  type NativeHttpMethod,
  type NativeOperationSpec,
  type NativeSchema,
  type NativeUnversionedOperationSpec,
  ORPC_ERROR_STATUSES,
  withErrors,
} from "@okf-kb/shared/contract";
import {
  type JsonSchema,
  OpenAPIGenerator,
  type OpenAPIV3_1,
  type OpenAPIV3_2,
} from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod";
import type { z } from "zod";

const DEFS_REF_PREFIX = "#/$defs/";
const COMPONENTS_REF_PREFIX = "#/components/schemas/";
const STANDARD_ERROR_REF: OpenAPIV3_1.ReferenceObject = {
  $ref: `${COMPONENTS_REF_PREFIX}StandardErrorEnvelope`,
};

const TAGS: OpenAPIV3_2.TagObject[] = [
  { name: "Health", description: "Liveness, readiness, and API docs" },
  {
    name: "Auth",
    description:
      "First-run setup, email/password login, session lifecycle, invitations & user profile",
  },
  {
    name: "Admin",
    description: "Platform administrator user management",
  },
  {
    name: "Workspaces",
    description:
      "Multi-tenant workspaces, invitations, RBAC, scoped API keys & audit logs",
  },
  {
    name: "Knowledge Bases",
    description: "OKF v0.3 knowledge bases",
  },
  {
    name: "OKF Pages",
    description:
      "Git-versioned OKF pages, history, diff, rollback, graph, claims & export",
  },
  {
    name: "Sources & Compile",
    description:
      "Document/Git/URL/Feishu/Notion ingestion and async agentic compilation",
  },
  {
    name: "External Sync",
    description:
      "Pluggable external platform connectors (GitHub, GitLab, Feishu, Lark, Web Crawl & custom plugins) with incremental sync-to-OKF compilation",
  },
  {
    name: "Retrieval & Q&A",
    description:
      "Pure OKF v0.3 H2 section multi-field BM25 + 1-hop typed epistemic graph search, exact section read & Claude Agent SDK Q&A",
  },
  {
    name: "MCP",
    description:
      "Remote Streamable HTTP Model Context Protocol endpoint (61 tools with agent, read, and full profiles, 4 resources, and 5 prompts)",
  },
];

const SECURITY_SCHEMES: Record<string, OpenAPIV3_2.SecuritySchemeObject> = {
  cookieAuth: { type: "apiKey", in: "cookie", name: "okf_session" },
  bearerAuth: {
    type: "http",
    scheme: "bearer",
    bearerFormat: "Session Token or API Key",
  },
  apiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
  webhookGithubSig: {
    type: "apiKey",
    in: "header",
    name: "X-Hub-Signature-256",
  },
  webhookGitlabToken: {
    type: "apiKey",
    in: "header",
    name: "X-Gitlab-Token",
  },
};

const METRICS_SECURITY_SCHEMES: Record<
  string,
  OpenAPIV3_2.SecuritySchemeObject
> = {
  metricsBearerAuth: {
    type: "http",
    scheme: "bearer",
    bearerFormat: "Metrics Token",
  },
  metricsHeaderAuth: {
    type: "apiKey",
    in: "header",
    name: "X-Metrics-Token",
  },
};

const DEFAULT_SECURITY: OpenAPIV3_2.SecurityRequirementObject[] = [
  { cookieAuth: [] },
  { bearerAuth: [] },
  { apiKeyAuth: [] },
];

type LowerMethod = Lowercase<NativeHttpMethod>;
type SchemaRecord = Record<string, OpenAPIV3_1.SchemaObject>;

const converter = new ZodToJsonSchemaConverter({
  cache: true,
  unrepresentable: "throw",
});
const generator = new OpenAPIGenerator({ converters: [converter] });
const cachedSpecPromises = new Map<
  boolean,
  Promise<OpenAPIV3_1.OpenAPIObject>
>();

function isZodSchema(schema: NativeSchema): schema is z.ZodType {
  return typeof schema === "object" && schema !== null && "~standard" in schema;
}

function sanitizeComponentName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/gu, "_") || "_";
}

function decodeDefRef(ref: string): string | undefined {
  if (!ref.startsWith(DEFS_REF_PREFIX)) return undefined;
  return ref
    .slice(DEFS_REF_PREFIX.length)
    .split("/")
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"))
    .join("/");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function rewriteDefRefs(
  value: unknown,
  renameMap: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => rewriteDefRefs(item, renameMap));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entryValue]) => {
      if (key === "$ref" && typeof entryValue === "string") {
        const defName = decodeDefRef(entryValue);
        const mapped =
          defName !== undefined ? renameMap.get(defName) : undefined;
        return [
          key,
          mapped !== undefined
            ? `${COMPONENTS_REF_PREFIX}${mapped}`
            : entryValue,
        ];
      }
      return [key, rewriteDefRefs(entryValue, renameMap)];
    }),
  );
}

function collectDefRefs(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectDefRefs(item, out);
    }
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, entryValue] of Object.entries(value)) {
    if (key === "$ref" && typeof entryValue === "string") {
      const defName = decodeDefRef(entryValue);
      if (defName !== undefined) out.add(defName);
      continue;
    }
    collectDefRefs(entryValue, out);
  }
}

function hoistJsonSchema(
  raw: JsonSchema,
  componentsSchemas: SchemaRecord,
  direction: "input" | "output",
): OpenAPIV3_1.SchemaObject {
  if (typeof raw === "boolean") {
    return raw ? {} : { not: {} };
  }
  const { $defs, $schema: _ignoredSchema, ...rest } = raw;
  if (!$defs || typeof $defs !== "object") {
    return structuredClone(rest) as OpenAPIV3_1.SchemaObject;
  }

  const defsByName = new Map<string, OpenAPIV3_1.SchemaObject>(
    Object.entries($defs)
      .filter((entry): entry is [string, JsonSchema] => entry[1] !== undefined)
      .map(([defName, defSchema]) => [
        defName,
        (typeof defSchema === "boolean"
          ? defSchema
            ? {}
            : { not: {} }
          : defSchema) as OpenAPIV3_1.SchemaObject,
      ]),
  );
  if (defsByName.size === 0) {
    return structuredClone(rest) as OpenAPIV3_1.SchemaObject;
  }

  const rootRefs = new Set<string>();
  collectDefRefs(rest, rootRefs);
  const reachable = new Set<string>();
  const depsByDef = new Map<string, Set<string>>();
  const pendingReach = [...rootRefs];
  while (pendingReach.length > 0) {
    const defName = pendingReach.pop();
    if (defName === undefined || reachable.has(defName)) continue;
    const defSchema = defsByName.get(defName);
    if (defSchema === undefined) continue;
    reachable.add(defName);
    const deps = new Set<string>();
    collectDefRefs(defSchema, deps);
    const knownDeps = new Set([...deps].filter((dep) => defsByName.has(dep)));
    depsByDef.set(defName, knownDeps);
    for (const dep of knownDeps) {
      if (!reachable.has(dep)) pendingReach.push(dep);
    }
  }
  if (reachable.size === 0) {
    return structuredClone(rest) as OpenAPIV3_1.SchemaObject;
  }

  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlinks = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (v: string) => {
    indices.set(v, nextIndex);
    lowlinks.set(v, nextIndex);
    nextIndex += 1;
    tarjanStack.push(v);
    onStack.add(v);

    for (const w of depsByDef.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlinks.set(v, Math.min(lowlinks.get(v) ?? 0, lowlinks.get(w) ?? 0));
      } else if (onStack.has(w)) {
        lowlinks.set(v, Math.min(lowlinks.get(v) ?? 0, indices.get(w) ?? 0));
      }
    }

    if (lowlinks.get(v) === indices.get(v)) {
      const component: string[] = [];
      for (;;) {
        const w = tarjanStack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      sccs.push(component);
    }
  };

  for (const defName of defsByName.keys()) {
    if (reachable.has(defName) && !indices.has(defName)) {
      strongConnect(defName);
    }
  }

  const suffix = direction === "input" ? "Input" : "Output";
  const renameMap = new Map<string, string>();
  const candidateName = (preferred: string, attempt: number): string =>
    attempt === 1
      ? preferred
      : attempt === 2
        ? `${preferred}${suffix}`
        : `${preferred}${attempt - 1}`;

  for (const component of sccs) {
    for (let attempt = 1; ; attempt += 1) {
      const trialMap = new Map(renameMap);
      const trialNames = new Set<string>();
      const assigned: Array<{ defName: string; name: string }> = [];

      for (const defName of component) {
        const preferred = sanitizeComponentName(defName);
        let name = candidateName(preferred, attempt);
        let disambiguator = attempt;
        while (trialNames.has(name)) {
          disambiguator += 1;
          name = candidateName(preferred, disambiguator);
        }
        trialNames.add(name);
        trialMap.set(defName, name);
        assigned.push({ defName, name });
      }

      const allFree = assigned.every(
        ({ name }) => componentsSchemas[name] === undefined,
      );
      if (allFree) {
        for (const { defName, name } of assigned) {
          renameMap.set(defName, name);
          const schema = defsByName.get(defName);
          if (schema !== undefined) {
            componentsSchemas[name] = rewriteDefRefs(
              structuredClone(schema),
              trialMap,
            ) as OpenAPIV3_1.SchemaObject;
          }
        }
        break;
      }

      const allMatch = assigned.every(({ defName, name }) => {
        const existing = componentsSchemas[name];
        const schema = defsByName.get(defName);
        if (existing === undefined || schema === undefined) return false;
        return (
          canonicalJson(existing) ===
          canonicalJson(rewriteDefRefs(schema, trialMap))
        );
      });
      if (allMatch) {
        for (const { defName, name } of assigned) {
          renameMap.set(defName, name);
        }
        break;
      }
    }
  }

  return rewriteDefRefs(
    structuredClone(rest),
    renameMap,
  ) as OpenAPIV3_1.SchemaObject;
}

function convertNativeSchema(
  schema: NativeSchema,
  componentsSchemas: SchemaRecord,
  direction: "input" | "output",
): OpenAPIV3_1.SchemaObject {
  if (isZodSchema(schema)) {
    const [jsonSchema] = converter.convert(schema, direction);
    return hoistJsonSchema(jsonSchema, componentsSchemas, direction);
  }
  return hoistJsonSchema(schema, componentsSchemas, direction);
}

function buildNativeOperation(
  op: NativeOperationSpec | NativeUnversionedOperationSpec,
  componentsSchemas: SchemaRecord,
): OpenAPIV3_1.OperationObject {
  const responses: OpenAPIV3_1.ResponsesObject = Object.fromEntries(
    Object.entries(op.responses).map(([status, resp]) => {
      const responseObject: OpenAPIV3_1.ResponseObject = {
        description: resp.description,
        ...(resp.headers
          ? {
              headers: Object.fromEntries(
                Object.entries(resp.headers).map(([headerName, header]) => [
                  headerName,
                  {
                    ...(header.description !== undefined
                      ? { description: header.description }
                      : {}),
                    ...(header.required !== undefined
                      ? { required: header.required }
                      : {}),
                    schema: convertNativeSchema(
                      header.schema,
                      componentsSchemas,
                      "output",
                    ),
                  } satisfies OpenAPIV3_1.HeaderObject,
                ]),
              ),
            }
          : {}),
        ...(resp.content
          ? {
              content: Object.fromEntries(
                Object.entries(resp.content).map(([mediaType, mediaSpec]) => [
                  mediaType,
                  mediaSpec.schema !== undefined
                    ? {
                        schema: convertNativeSchema(
                          mediaSpec.schema,
                          componentsSchemas,
                          "output",
                        ),
                      }
                    : {},
                ]),
              ),
            }
          : {}),
      };
      return [status, responseObject];
    }),
  );

  for (const errorCode of op.errorStatuses ?? []) {
    const status = ORPC_ERROR_STATUSES[errorCode];
    if (!(status in responses)) {
      responses[status] = {
        description: withErrors(errorCode)[errorCode].message,
        content: {
          "application/json": {
            schema: STANDARD_ERROR_REF,
          },
        },
      };
    }
  }

  const security =
    "security" in op && op.security !== undefined
      ? op.security.map((requirement) =>
          Object.fromEntries(
            Object.entries(requirement).map(([scheme, scopes]) => [
              scheme,
              [...scopes],
            ]),
          ),
        )
      : op.public
        ? []
        : undefined;

  const parameters: OpenAPIV3_1.ParameterObject[] | undefined =
    op.parameters && op.parameters.length > 0
      ? op.parameters.map((param) => ({
          name: param.name,
          in: param.in,
          ...(param.required !== undefined ? { required: param.required } : {}),
          ...(param.description !== undefined
            ? { description: param.description }
            : {}),
          schema: convertNativeSchema(param.schema, componentsSchemas, "input"),
        }))
      : undefined;

  const requestBody: OpenAPIV3_1.RequestBodyObject | undefined = op.requestBody
    ? {
        ...(op.requestBody.required !== undefined
          ? { required: op.requestBody.required }
          : {}),
        ...(op.requestBody.description !== undefined
          ? { description: op.requestBody.description }
          : {}),
        content: Object.fromEntries(
          Object.entries(op.requestBody.content).map(
            ([mediaType, mediaSpec]) => [
              mediaType,
              mediaSpec.schema !== undefined
                ? {
                    schema: convertNativeSchema(
                      mediaSpec.schema,
                      componentsSchemas,
                      "input",
                    ),
                  }
                : {},
            ],
          ),
        ),
      }
    : undefined;

  return {
    operationId: op.operationId,
    tags: [...op.tags],
    summary: op.summary,
    ...(op.description !== undefined ? { description: op.description } : {}),
    ...(security !== undefined ? { security } : {}),
    ...(parameters !== undefined ? { parameters } : {}),
    ...(requestBody !== undefined ? { requestBody } : {}),
    responses,
  };
}

async function generateOpenApiDocument(
  metricsEnabled: boolean,
): Promise<OpenAPIV3_1.OpenAPIObject> {
  const baseSchemas: SchemaRecord = {};
  convertNativeSchema(StandardErrorEnvelopeSchema, baseSchemas, "output");

  const doc = await generator.generate(clientContract, {
    version: "3.1.0",
    base: {
      info: {
        title: "OKF-KB Platform API",
        version: "0.1.0",
        description:
          "Enterprise Open Knowledge Format (OKF v0.3) Knowledge Base Platform HTTP REST & Remote Streamable HTTP MCP API.",
      },
      tags: TAGS,
      security: DEFAULT_SECURITY,
      components: {
        securitySchemes: metricsEnabled
          ? { ...SECURITY_SCHEMES, ...METRICS_SECURITY_SCHEMES }
          : SECURITY_SCHEMES,
        schemas: baseSchemas as Record<string, OpenAPIV3_2.SchemaObject>,
      },
    },
    errorStatuses: ORPC_ERROR_STATUSES,
    errorResponseBodySchema: STANDARD_ERROR_REF,
  });

  doc.components ??= {};
  doc.components.schemas ??= {};
  const componentsSchemas = doc.components.schemas as SchemaRecord;
  delete componentsSchemas.UndefinedError;

  doc.paths ??= {};
  const nativeOperations: readonly (
    NativeOperationSpec | NativeUnversionedOperationSpec
  )[] = [
    ...NATIVE_VERSIONED_OPERATIONS.filter((op) => !op.cachedContractKey),
    ...NATIVE_UNVERSIONED_OPERATIONS.filter(
      (op) => metricsEnabled || !op.requiresMetrics,
    ),
  ];

  for (const op of nativeOperations) {
    const methodKey = op.method.toLowerCase() as LowerMethod;
    const pathItem = (doc.paths[op.path] ??= {});
    if (pathItem[methodKey] !== undefined) {
      throw new Error(
        `Duplicate OpenAPI operation for ${op.method} ${op.path} (${op.operationId}).`,
      );
    }
    pathItem[methodKey] = buildNativeOperation(op, componentsSchemas);
  }

  return doc;
}

export async function buildOpenApiSpec(
  serverUrl = "http://localhost:3100",
  options?: { metricsEnabled?: boolean },
): Promise<OpenAPIV3_1.OpenAPIObject> {
  const metricsEnabled = options?.metricsEnabled ?? true;
  let pending = cachedSpecPromises.get(metricsEnabled);
  if (!pending) {
    pending = generateOpenApiDocument(metricsEnabled).catch(
      (error: unknown) => {
        cachedSpecPromises.delete(metricsEnabled);
        throw error;
      },
    );
    cachedSpecPromises.set(metricsEnabled, pending);
  }
  const baseDoc = await pending;
  return {
    ...baseDoc,
    servers: [{ url: serverUrl }],
  };
}

export function renderOpenApiDocsHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OKF-KB Platform API Explorer</title>
  <style>
    :root { color-scheme: light; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #f8fafc; color: #0f172a; }
    header { background: #0f172a; color: #f8fafc; padding: 18px 24px; display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; }
    header h1 { margin: 0; font-size: 18px; letter-spacing: -0.01em; }
    header a { color: #93c5fd; font-size: 13px; text-decoration: none; }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .controls label { font-size: 12px; color: #cbd5e1; }
    .controls input { padding: 6px 10px; border-radius: 6px; border: 1px solid #334155; background: #1e293b; color: #f8fafc; width: 240px; font-size: 13px; }
    main { max-width: 1120px; margin: 20px auto; padding: 0 20px 60px; }
    .tag { margin-top: 24px; }
    .tag h2 { font-size: 15px; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; margin-bottom: 4px; }
    .tag-desc { margin: 0 0 10px; font-size: 12px; color: #64748b; }
    .op { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; margin: 10px 0; overflow: hidden; }
    .op-head { display: flex; gap: 12px; align-items: center; padding: 10px 14px; cursor: pointer; }
    .op-head:hover { background: #f8fafc; }
    .method { font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; min-width: 54px; text-align: center; background: #e2e8f0; color: #334155; }
    .GET { background: #dbeafe; color: #1d4ed8; }
    .POST { background: #dcfce7; color: #15803d; }
    .PUT { background: #fef3c7; color: #b45309; }
    .PATCH { background: #ede9fe; color: #6d28d9; }
    .DELETE { background: #fee2e2; color: #b91c1c; }
    .path { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 13px; font-weight: 600; }
    .summary { color: #64748b; font-size: 13px; margin-left: auto; text-align: right; }
    .op-body { display: none; border-top: 1px solid #e2e8f0; padding: 14px; background: #fcfcfd; }
    .op.open .op-body { display: block; }
    .section-title { font-size: 12px; font-weight: 700; color: #334155; margin: 12px 0 6px; text-transform: uppercase; letter-spacing: 0.04em; }
    .param-table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 10px; }
    .param-table th, .param-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    .param-table th { color: #475569; font-weight: 600; }
    .mono { font-family: ui-monospace, SFMono-Regular, monospace; }
    details { margin: 6px 0; }
    details summary { cursor: pointer; font-size: 12px; font-weight: 600; color: #334155; padding: 4px 0; }
    .row { display: flex; gap: 8px; margin: 10px 0; }
    .row input, textarea { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px; width: 100%; box-sizing: border-box; }
    button { background: #0f172a; color: #fff; border: none; border-radius: 6px; padding: 8px 14px; font-size: 13px; cursor: pointer; white-space: nowrap; }
    button:hover { background: #1e293b; }
    pre { background: #0f172a; color: #e2e8f0; padding: 12px; border-radius: 6px; overflow: auto; font-size: 12px; max-height: 360px; margin: 6px 0 0; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>OKF-KB Platform API Explorer</h1>
      <a href="/openapi.json" target="_blank" rel="noreferrer">Download OpenAPI 3.1 JSON (/openapi.json)</a>
    </div>
    <div class="controls">
      <label for="apiKey">Bearer Token / API Key:</label>
      <input id="apiKey" type="password" value="" autocomplete="off" placeholder="Optional Bearer token or API key" />
    </div>
  </header>
  <main id="app">Loading OpenAPI 3.1 specification...</main>
  <script>
    const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

    function el(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function resolveSchemaPreview(schema, componentsSchemas, seen, depth) {
      if (!schema || typeof schema !== "object") return schema;
      if (depth > 4) return schema;
      if (Array.isArray(schema)) {
        return schema.map((item) => resolveSchemaPreview(item, componentsSchemas, seen, depth + 1));
      }
      if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/components/schemas/")) {
        const name = schema.$ref.slice("#/components/schemas/".length);
        if (seen.has(name) || !componentsSchemas || !Object.prototype.hasOwnProperty.call(componentsSchemas, name)) {
          return { $ref: schema.$ref };
        }
        const nextSeen = new Set(seen);
        nextSeen.add(name);
        return resolveSchemaPreview(componentsSchemas[name], componentsSchemas, nextSeen, depth + 1);
      }
      const out = {};
      for (const [k, v] of Object.entries(schema)) {
        out[k] = resolveSchemaPreview(v, componentsSchemas, seen, depth + 1);
      }
      return out;
    }

    function createSchemaDetails(label, schema, componentsSchemas) {
      const details = el("details");
      details.append(el("summary", "", label));
      const preview = resolveSchemaPreview(schema, componentsSchemas, new Set(), 0);
      details.append(el("pre", "", JSON.stringify(preview, null, 2)));
      return details;
    }

    function renderParameters(params, componentsSchemas) {
      const wrap = el("div");
      wrap.append(el("div", "section-title", "Parameters"));
      const table = el("table", "param-table");
      const thead = el("thead");
      const headRow = el("tr");
      for (const col of ["Name", "In", "Required", "Schema"]) {
        headRow.append(el("th", "", col));
      }
      thead.append(headRow);
      table.append(thead);
      const tbody = el("tbody");
      for (const p of params) {
        const tr = el("tr");
        tr.append(el("td", "mono", String(p.name || "")));
        tr.append(el("td", "", String(p.in || "")));
        tr.append(el("td", "", p.required ? "yes" : "no"));
        const schemaCell = el("td", "mono");
        const resolved = resolveSchemaPreview(p.schema || {}, componentsSchemas, new Set(), 0);
        schemaCell.textContent = JSON.stringify(resolved);
        tr.append(schemaCell);
        tbody.append(tr);
      }
      table.append(tbody);
      wrap.append(table);
      return wrap;
    }

    function inferDefaultAcceptHeader(method, responses) {
      const mediaTypes = new Set();
      for (const [status, resp] of Object.entries(responses || {})) {
        if (!/^2\\d\\d$/.test(status) || !resp || !resp.content) continue;
        for (const mediaType of Object.keys(resp.content)) {
          mediaTypes.add(mediaType);
        }
      }
      if (mediaTypes.has("application/json") && mediaTypes.has("text/event-stream")) {
        return "application/json, text/event-stream";
      }
      if (method === "GET" && mediaTypes.has("text/event-stream") && mediaTypes.size === 1) {
        return "text/event-stream";
      }
      return "";
    }

    async function init() {
      const app = document.getElementById("app");
      const res = await fetch("/openapi.json", { credentials: "same-origin" });
      const spec = await res.json();
      const componentsSchemas = (spec.components && spec.components.schemas) || {};
      const tagDescriptions = new Map(
        (spec.tags || []).map((t) => [t.name, t.description || ""]),
      );
      const grouped = new Map();
      for (const t of spec.tags || []) {
        grouped.set(t.name, []);
      }
      for (const [pathStr, methods] of Object.entries(spec.paths || {})) {
        for (const [method, meta] of Object.entries(methods || {})) {
          const upper = method.toUpperCase();
          if (!ALLOWED_METHODS.has(upper) || !meta || typeof meta !== "object") continue;
          const tag = (meta.tags && meta.tags[0]) || "General";
          if (!grouped.has(tag)) grouped.set(tag, []);
          grouped.get(tag).push({ method: upper, path: pathStr, meta });
        }
      }

      app.replaceChildren();
      for (const [tag, items] of grouped.entries()) {
        if (!items.length) continue;
        const sec = el("section", "tag");
        sec.append(el("h2", "", tag));
        const desc = tagDescriptions.get(tag);
        if (desc) sec.append(el("p", "tag-desc", desc));

        for (const item of items) {
          const card = el("div", "op");
          const head = el("div", "op-head");
          head.append(
            el("span", "method " + item.method, item.method),
            el("span", "path", item.path),
            el("span", "summary", String(item.meta.summary || "")),
          );
          head.addEventListener("click", () => card.classList.toggle("open"));

          const body = el("div", "op-body");

          if (Array.isArray(item.meta.parameters) && item.meta.parameters.length > 0) {
            body.append(renderParameters(item.meta.parameters, componentsSchemas));
          }

          if (item.meta.requestBody && item.meta.requestBody.content) {
            body.append(el("div", "section-title", "Request Body"));
            for (const [mediaType, mediaObj] of Object.entries(item.meta.requestBody.content)) {
              if (mediaObj && mediaObj.schema) {
                body.append(createSchemaDetails("Schema (" + mediaType + ")", mediaObj.schema, componentsSchemas));
              }
            }
          }

          if (item.meta.responses) {
            body.append(el("div", "section-title", "Responses"));
            for (const [status, resp] of Object.entries(item.meta.responses)) {
              const descText = (resp && resp.description) ? " - " + resp.description : "";
              const contentEntries = resp && resp.content ? Object.entries(resp.content) : [];
              if (contentEntries.length === 0) {
                body.append(el("div", "mono", status + descText));
              } else {
                for (const [mediaType, mediaObj] of contentEntries) {
                  if (mediaObj && mediaObj.schema) {
                    body.append(
                      createSchemaDetails(
                        status + descText + " (" + mediaType + ")",
                        mediaObj.schema,
                        componentsSchemas,
                      ),
                    );
                  } else {
                    body.append(el("div", "mono", status + descText + " (" + mediaType + ")"));
                  }
                }
              }
            }
          }

          body.append(el("div", "section-title", "Try It Out"));
          const pathInput = el("input");
          pathInput.value = item.path;
          const row = el("div", "row");
          const sendBtn = el("button", "", "Send");
          sendBtn.type = "button";
          row.append(pathInput, sendBtn);
          body.append(row);

          const acceptRow = el("div", "row");
          const acceptInput = el("input");
          acceptInput.placeholder = "Optional Accept header (e.g. application/json, text/event-stream)";
          acceptInput.setAttribute("aria-label", "Accept header");
          acceptInput.value = inferDefaultAcceptHeader(item.method, item.meta.responses);
          acceptRow.append(acceptInput);
          body.append(acceptRow);

          let bodyInput = null;
          if (item.method === "POST" || item.method === "PUT" || item.method === "PATCH") {
            bodyInput = el("textarea");
            bodyInput.rows = 4;
            bodyInput.placeholder = '{"key": "value"}';
            body.append(bodyInput);
          }

          const out = el("pre");
          out.style.display = "none";
          body.append(out);

          sendBtn.addEventListener("click", async () => {
            const targetPath = pathInput.value.trim();
            if (!targetPath.startsWith("/") || targetPath.startsWith("//") || targetPath.includes("\\\\")) {
              out.style.display = "block";
              out.textContent = "Blocked: request path must be a same-origin relative path starting with /.";
              return;
            }
            let resolved;
            try {
              resolved = new URL(targetPath, window.location.origin);
            } catch {
              out.style.display = "block";
              out.textContent = "Blocked: invalid request path.";
              return;
            }
            if (resolved.origin !== window.location.origin || resolved.pathname.startsWith("//")) {
              out.style.display = "block";
              out.textContent = "Blocked: cross-origin requests are not allowed.";
              return;
            }
            const keyInput = document.getElementById("apiKey");
            const key = keyInput ? keyInput.value.trim() : "";
            const headers = {};
            if (key) headers["Authorization"] = "Bearer " + key;
            const acceptVal = acceptInput.value.trim();
            if (acceptVal) headers["Accept"] = acceptVal;
            const opts = {
              method: item.method,
              headers,
              credentials: "same-origin",
              redirect: "error",
            };
            if (bodyInput && bodyInput.value.trim()) {
              headers["Content-Type"] = "application/json";
              opts.body = bodyInput.value;
            }
            out.style.display = "block";
            out.textContent = "Sending...";
            try {
              const r = await fetch(resolved.href, opts);
              const txt = await r.text();
              let formatted = txt;
              try { formatted = JSON.stringify(JSON.parse(txt), null, 2); } catch {}
              out.textContent =
                "HTTP " +
                r.status +
                " (X-Request-Id: " +
                (r.headers.get("x-request-id") || "-") +
                ")\\n\\n" +
                formatted;
            } catch (err) {
              out.textContent = String(err);
            }
          });

          card.append(head, body);
          sec.append(card);
        }
        app.append(sec);
      }
    }

    init().catch((err) => {
      const app = document.getElementById("app");
      if (app) app.textContent = "Failed to load OpenAPI specification: " + String(err);
    });
  </script>
</body>
</html>`;
}
