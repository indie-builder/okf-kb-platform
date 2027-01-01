import { ORPC_ERROR_STATUSES } from "@okf-kb/shared/contract";
import { ProcedureContract } from "@orpc/contract";
import { getOpenAPIMeta } from "@orpc/openapi";
import {
  OpenAPIHandler,
  type OpenAPIHandlerOptions,
} from "@orpc/openapi/fetch";
import {
  type AnyProcedure,
  type AnyRouter,
  Lazy,
  onError,
  Procedure,
  type Router,
  type StandardLazyRequest,
  type StandardUrl,
  unlazy,
} from "@orpc/server";
import {
  HeadMethodHandlerPlugin,
  RequestHeadersPlugin,
  ResponseHeadersPlugin,
} from "@orpc/server/plugins";
import type { StandardHandlerInterceptor } from "@orpc/server/standard";
import type { Hono, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { Ctx } from "../routes/helpers.js";
import type { AppVariables } from "../services/auth.js";
import { badRequest } from "../services/errors.js";
import type { OrpcHttpContext } from "./context.js";
import {
  encodeOrpcErrorResponseBody,
  normalizeOrpcFailure,
  toOrpcHttpError,
} from "./errors.js";

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const INVALID_JSON_MESSAGE = "Request body must be valid JSON.";

type BodyMode = "none" | "optional" | "required" | "passthrough";

const RUNTIME_ERROR_STATUSES: Readonly<Record<string, number>> = {
  ...ORPC_ERROR_STATUSES,
  INTERNAL_SERVER_ERROR: 500,
};

const ORPC_MOUNT_HANDLERS = new WeakSet<object>();

export function isOrpcMountHandler(fn: unknown): boolean {
  return typeof fn === "function" && ORPC_MOUNT_HANDLERS.has(fn);
}

export interface ImplementedProcedureEntry {
  readonly path: readonly string[];
  readonly procedure: AnyProcedure;
  readonly method: string;
  readonly fullPath: string;
}

export interface MountedOrpcProcedure extends ImplementedProcedureEntry {
  readonly honoPath: string;
}

export interface CreateOrpcHttpHandlerOptions<
  T extends OrpcHttpContext = OrpcHttpContext,
> extends Omit<
  OpenAPIHandlerOptions<T>,
  "errorStatuses" | "errorResponseBodyEncoder"
> {
  optionalBodyOps?: ReadonlySet<string>;
}

export interface MountOrpcRouterOptions<
  T extends OrpcHttpContext = OrpcHttpContext,
> {
  prefix?: `/${string}`;
  handler?: OpenAPIHandler<T>;
  handlerOptions?: CreateOrpcHttpHandlerOptions<T>;
  routeMiddleware?: ReadonlyMap<
    string,
    MiddlewareHandler<{ Variables: AppVariables }>
  >;
  preDecodeGuards?: ReadonlyMap<string, (context: T) => void>;
}

function joinHttpPath(prefix: string | undefined, routePath: string): string {
  const raw = prefix ? `${prefix}/${routePath}` : routePath;
  const normalized = `/${raw.replace(/^\/+/u, "").replace(/\/+/gu, "/")}`;
  return normalized.length > 1 ? normalized.replace(/\/+$/u, "") : normalized;
}

function toHonoPath(fullPath: string, stripPrefix?: string): string {
  let target = fullPath;
  if (stripPrefix) {
    const cleanPrefix = stripPrefix.replace(/\/+$/u, "");
    if (target === cleanPrefix) {
      target = "/";
    } else if (target.startsWith(`${cleanPrefix}/`)) {
      target = target.slice(cleanPrefix.length);
    } else {
      throw new Error(
        `oRPC procedure path "${fullPath}" does not start with mount prefix "${cleanPrefix}".`,
      );
    }
  }
  return target.replace(/\{([A-Za-z0-9_]+)\}/gu, ":$1");
}

function extractBodySchema(procedure: AnyProcedure): z.ZodType | undefined {
  const schemas = procedure["~orpc"].inputSchemas ?? [];
  return schemas
    .map((raw) => (raw instanceof z.ZodOptional ? raw.unwrap() : raw))
    .map((schema) =>
      schema instanceof z.ZodObject && "body" in schema.shape
        ? schema.shape.body
        : undefined,
    )
    .find(
      (candidate): candidate is z.ZodType => candidate instanceof z.ZodType,
    );
}

function resolveBodyMode(
  procedure: AnyProcedure,
  path: readonly string[],
  optionalBodyOps?: ReadonlySet<string>,
): BodyMode {
  const meta = getOpenAPIMeta(procedure);
  const method = (meta?.method ?? "POST").toUpperCase();
  if (!BODY_METHODS.has(method)) return "none";
  if (meta?.requestBodyHint === "none") return "none";
  if (meta?.requestBodyHint !== undefined && meta.requestBodyHint !== "json") {
    return "passthrough";
  }
  if (optionalBodyOps?.has(path.join("."))) return "optional";
  const bodySchema = extractBodySchema(procedure);
  if (!bodySchema) return "none";
  if (
    bodySchema.safeParse(undefined).success &&
    bodySchema.safeParse(null).success
  ) {
    return "optional";
  }
  return "required";
}

function normalizeEmptyIdempotencyHeader(request: StandardLazyRequest): void {
  const raw = request.headers["idempotency-key"];
  if (raw === undefined) return;
  const isEmpty =
    typeof raw === "string"
      ? raw.trim() === ""
      : raw.every((value) => value.trim() === "");
  if (!isEmpty) return;
  const nextHeaders = { ...request.headers };
  delete nextHeaders["idempotency-key"];
  request.headers = nextHeaders;
}

function normalizeScalarQueryParams(
  request: StandardLazyRequest,
  procedure: AnyProcedure,
): void {
  const queryStart = request.url.indexOf("?");
  if (queryStart === -1) return;
  const hashStart = request.url.indexOf("#", queryStart);
  const search =
    hashStart === -1
      ? request.url.slice(queryStart + 1)
      : request.url.slice(queryStart + 1, hashStart);
  if (!search) return;

  const queryStyles = getOpenAPIMeta(procedure)?.queryStyles;
  const entries = Array.from(new URLSearchParams(search).entries());
  const seen = new Set<string>();
  const kept = entries.filter(([key]) => {
    if (key.includes("[")) return false;
    if (queryStyles?.[key] === "array") return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (kept.length === entries.length) return;

  const nextSearch = new URLSearchParams(kept).toString();
  const base = request.url.slice(0, queryStart);
  const hash = hashStart === -1 ? "" : request.url.slice(hashStart);
  request.url =
    `${base}${nextSearch ? `?${nextSearch}` : ""}${hash}` as StandardUrl;
}

async function readRawBodyText(
  resolveBody: StandardLazyRequest["resolveBody"],
): Promise<string> {
  const raw = await resolveBody("octet-stream");
  if (raw instanceof ReadableStream) {
    return Bun.readableStreamToText(raw);
  }
  if (typeof raw === "string") return raw;
  return "";
}

function parseJsonBodyText(text: string, optional: boolean): unknown {
  if (text.trim() === "") {
    if (optional) return {};
    throw badRequest(INVALID_JSON_MESSAGE);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw badRequest(INVALID_JSON_MESSAGE);
  }
  return optional ? (parsed ?? {}) : parsed;
}

function createLegacyInputInterceptor<T extends OrpcHttpContext>(
  optionalBodyOps?: ReadonlySet<string>,
): StandardHandlerInterceptor<T> {
  const bodyModeCache = new WeakMap<AnyProcedure, BodyMode>();

  return async (opts) => {
    normalizeEmptyIdempotencyHeader(opts.request);
    normalizeScalarQueryParams(opts.request, opts.procedure);

    let mode = bodyModeCache.get(opts.procedure);
    if (mode === undefined) {
      mode = resolveBodyMode(opts.procedure, opts.path, optionalBodyOps);
      bodyModeCache.set(opts.procedure, mode);
    }

    if (mode === "none") {
      opts.request.resolveBody = async () => undefined;
    } else if (mode === "optional" || mode === "required") {
      const originalResolveBody = opts.request.resolveBody;
      const optional = mode === "optional";
      opts.request.resolveBody = async () => {
        const text = await readRawBodyText(originalResolveBody);
        return parseJsonBodyText(text, optional);
      };
    }

    return opts.next();
  };
}

function toProcedureEntry(
  node: AnyProcedure,
  path: readonly string[],
): ImplementedProcedureEntry {
  const meta = getOpenAPIMeta(node);
  const method = (meta?.method ?? "POST").toUpperCase();
  const rawPath = meta?.path ?? `/${path.join("/")}`;
  return {
    path,
    procedure: node,
    method,
    fullPath: joinHttpPath(meta?.prefix, rawPath),
  };
}

export function enumerateImplementedProcedures(
  router: AnyRouter,
): ImplementedProcedureEntry[] {
  const walk = (
    node: unknown,
    path: readonly string[],
  ): ImplementedProcedureEntry[] => {
    if (node instanceof Lazy) {
      throw new Error(
        `Lazy oRPC router at "${path.join(".")}" requires enumerateImplementedProceduresAsync.`,
      );
    }
    if (node instanceof Procedure) {
      return [toProcedureEntry(node, path)];
    }
    if (node instanceof ProcedureContract) return [];
    if (typeof node !== "object" || node === null) return [];
    return Object.entries(node).flatMap(([key, child]) =>
      walk(child, [...path, key]),
    );
  };

  return walk(router, []);
}

export async function enumerateImplementedProceduresAsync(
  router: AnyRouter,
): Promise<ImplementedProcedureEntry[]> {
  const walk = async (
    node: unknown,
    path: readonly string[],
  ): Promise<ImplementedProcedureEntry[]> => {
    if (node instanceof Lazy) {
      const { default: resolved } = await unlazy(node);
      return walk(resolved, path);
    }
    if (node instanceof Procedure) {
      return [toProcedureEntry(node, path)];
    }
    if (node instanceof ProcedureContract) return [];
    if (typeof node !== "object" || node === null) return [];
    const nested = await Promise.all(
      Object.entries(node).map(([key, child]) => walk(child, [...path, key])),
    );
    return nested.flat();
  };

  return walk(router, []);
}

export function createOrpcHttpHandler<
  T extends OrpcHttpContext = OrpcHttpContext,
>(
  router: Router<T>,
  options?: CreateOrpcHttpHandlerOptions<T>,
): OpenAPIHandler<T> {
  const { optionalBodyOps, plugins, interceptors, ...rest } = options ?? {};

  return new OpenAPIHandler<T>(router, {
    ...rest,
    plugins: [
      new RequestHeadersPlugin<T>(),
      new ResponseHeadersPlugin<T>(),
      new HeadMethodHandlerPlugin(),
      ...(plugins ?? []),
    ],
    errorStatuses: RUNTIME_ERROR_STATUSES,
    errorResponseBodyEncoder: encodeOrpcErrorResponseBody,
    interceptors: [
      onError(async (error, { context }) => {
        throw await toOrpcHttpError(error, context);
      }),
      ...(interceptors ?? []),
      createLegacyInputInterceptor<T>(optionalBodyOps),
    ],
  });
}

export function mountOrpcRouterOnHono<
  T extends OrpcHttpContext = OrpcHttpContext,
>(
  hono: Hono<{ Variables: AppVariables }>,
  router: Router<T>,
  makeContext: (c: Ctx) => T,
  options?: MountOrpcRouterOptions<T>,
): MountedOrpcProcedure[] {
  const handler =
    options?.handler ?? createOrpcHttpHandler(router, options?.handlerOptions);
  const procedures = enumerateImplementedProcedures(router);

  return procedures.map((entry) => {
    const honoPath = toHonoPath(entry.fullPath, options?.prefix);
    const routeKey = `${entry.method} ${entry.fullPath}`;
    const middleware = options?.routeMiddleware?.get(routeKey);
    const guards = options?.preDecodeGuards;
    const routeHandler = async (c: Ctx) => {
      const context = makeContext(c);
      if (guards) {
        const rawMethod = c.req.method.toUpperCase();
        const guardMethod = rawMethod === "HEAD" ? "GET" : rawMethod;
        const guard = guards.get(`${guardMethod} ${entry.fullPath}`);
        if (guard) {
          try {
            guard(context);
          } catch (error) {
            const failure = await normalizeOrpcFailure(error, context);
            return c.json(
              failure.envelope,
              failure.status as ContentfulStatusCode,
            );
          }
        }
      }
      const result = await handler.handle(c.req.raw, { context });
      if (!result.matched) return c.notFound();
      return c.newResponse(result.response.body, result.response);
    };
    ORPC_MOUNT_HANDLERS.add(routeHandler);
    if (middleware) {
      hono.on(entry.method, honoPath, middleware, routeHandler);
    } else {
      hono.on(entry.method, honoPath, routeHandler);
    }
    return { ...entry, honoPath };
  });
}
