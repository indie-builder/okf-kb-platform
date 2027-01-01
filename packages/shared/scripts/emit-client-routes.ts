import path from "node:path";
import { minifyRouterContract } from "@orpc/contract";
import {
  clientContract,
  NATIVE_VERSIONED_OPERATIONS,
} from "../dist/contract/index.js";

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pruneStyles = (value: unknown) => {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

const pruneNode = (node: unknown): unknown => {
  if (!isRecord(node)) return node;
  if ("~orpc" in node && isRecord(node["~orpc"])) {
    const rawMeta = isRecord(node["~orpc"].meta) ? node["~orpc"].meta : {};
    const rawOpenApi = isRecord(rawMeta["~openapi"]) ? rawMeta["~openapi"] : {};
    const openApiEntries = CODEC_OPENAPI_KEYS.flatMap<
      readonly [string, unknown]
    >((key) => {
      const value = rawOpenApi[key];
      if (value === undefined) return [];
      if (key === "queryStyles" || key === "paramsStyles") {
        const cleaned = pruneStyles(value);
        return cleaned ? [[key, cleaned]] : [];
      }
      return [[key, value]];
    });
    return {
      "~orpc": {
        errorMap: {},
        meta: {
          "~openapi": Object.fromEntries(openApiEntries),
        },
      },
    };
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, child]) => [key, pruneNode(child)]),
  );
};

const chatPath = NATIVE_VERSIONED_OPERATIONS.find(
  (op) => op.operationId === "retrieval.chat",
)?.path;

if (!chatPath) {
  throw new Error(
    "Missing NATIVE_VERSIONED_OPERATIONS entry for retrieval.chat",
  );
}

const routes = pruneNode(minifyRouterContract(clientContract));
const outDir = path.resolve(import.meta.dir, "..", "dist", "contract");

await Promise.all([
  Bun.write(
    path.join(outDir, "client-routes.js"),
    `export const clientContractRoutes = ${JSON.stringify(routes)};\nexport const CHAT_PATH = ${JSON.stringify(chatPath)};\n`,
  ),
  Bun.write(
    path.join(outDir, "client-routes.d.ts"),
    `import type { AnyContractRouter } from "@orpc/contract";\nexport declare const clientContractRoutes: AnyContractRouter;\nexport declare const CHAT_PATH: string;\n`,
  ),
]);
