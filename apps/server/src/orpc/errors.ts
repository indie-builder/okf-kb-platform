import {
  BrowseSyncResourcesInputSchema,
  BusinessGraphQuerySchema,
  ChatFeedbackRatingSchema,
  ChatGovernanceStatusSchema,
  ERROR_CODES,
  RequestStatusSchema,
  type StandardErrorEnvelope,
  VerificationLedgerStatusSchema,
} from "@okf-kb/shared";
import {
  ORPC_ERROR_STATUSES,
  type OrpcErrorCode,
} from "@okf-kb/shared/contract";
import { type AnyORPCError, ORPCError, ValidationError } from "@orpc/server";
import { z } from "zod";
import { parsePaginationQuery } from "../lib/pagination.js";
import {
  AppError,
  badRequest,
  buildStandardErrorEnvelope,
  type NormalizedError,
  normalizeError,
} from "../services/errors.js";
import { normalizePagePath } from "../services/kb/text-utils.js";
import {
  PageVersionConflictError,
  ProposalRequiredError,
} from "../services/kb/types.js";
import { actorOf, type OrpcHttpContext } from "./context.js";

export interface OrpcNormalizedFailure {
  status: number;
  envelope: StandardErrorEnvelope;
  isOperational: boolean;
}

const TRANSPORT_ROOT_SEGMENTS = new Set(["body", "params", "query", "headers"]);
const PAGINATION_QUERY_KEYS = new Set([
  "pageSize",
  "limit",
  "offset",
  "page",
  "sortOrder",
  "cursor",
]);
const WORKSPACE_KBS_PATH_RE = /^\/api\/v1\/workspaces\/[^/]+\/kbs$/u;
const WORKSPACE_API_KEYS_PATH_RE = /^\/api\/v1\/workspaces\/[^/]+\/api-keys$/u;
const KB_SYNC_CONNECTIONS_PATH_RE =
  /^\/api\/v1\/kbs\/[^/]+\/sync-connections$/u;
const KB_PAGE_HISTORY_PATH_RE = /^\/api\/v1\/kbs\/[^/]+\/pages\/history$/u;
const KB_PAGE_CONTENT_PATH_RE = /^\/api\/v1\/kbs\/[^/]+\/pages\/content$/u;
const KB_PAGE_DIFF_PATH_RE = /^\/api\/v1\/kbs\/[^/]+\/pages\/diff$/u;
const KB_REQUESTS_PATH_RE = /^\/api\/v1\/kbs\/[^/]+\/requests$/u;
const AUDIT_LOGS_PATH_RE = /^\/api\/v1\/workspaces\/[^/]+\/audit-logs$/u;
const KB_FEEDBACK_PATH_RE = /^\/api\/v1\/kbs\/[^/]+\/feedback$/u;
const KB_LEDGERS_PATH_RE = /^\/api\/v1\/kbs\/[^/]+\/ledgers$/u;
const KB_BUSINESS_GRAPH_PATH_RE = /^\/api\/v1\/kbs\/[^/]+\/business-graph$/u;
const SYNC_DRAFT_BROWSE_PATH_RE =
  /^\/api\/v1\/kbs\/[^/]+\/sync-connections\/browse$/u;
const REQUEST_SCOPE_SCHEMA = z.enum(["mine", "team"]);
const ERROR_CODE_SET = new Set<string>(ERROR_CODES);
const INVALID_JSON_MESSAGE = "Request body must be valid JSON.";

class NormalizedOrpcError extends ORPCError<
  OrpcErrorCode,
  StandardErrorEnvelope
> {}

const STATUS_TO_ORPC_CODE = new Map<number, OrpcErrorCode>(
  (Object.entries(ORPC_ERROR_STATUSES) as Array<[OrpcErrorCode, number]>).map(
    ([code, status]) => [status, code],
  ),
);

const ORPC_CODE_TO_STATUS = new Map<string, number>(
  Object.entries(ORPC_ERROR_STATUSES),
);

const FALLBACK_ERROR_ENVELOPE: StandardErrorEnvelope = {
  error: {
    code: "internal_error",
    message: "Internal server error.",
  },
};

interface SanitizedValidationIssue {
  path: string;
  code: string;
  message: string;
}

interface ValidationIssueLike {
  readonly message: string;
  readonly path?: ValidationError["issues"][number]["path"];
  readonly code?: unknown;
  readonly expected?: unknown;
  readonly type?: unknown;
  readonly errors?: unknown;
}

const isUnknownArray = (value: unknown): value is readonly unknown[] =>
  Array.isArray(value);

function isValidationIssueLike(value: unknown): value is ValidationIssueLike {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "message" in value &&
    typeof value.message === "string"
  );
}

function extractPathSegments(
  path: ValidationError["issues"][number]["path"],
): string[] {
  if (!path || path.length === 0) return [];
  return path.map((segment) =>
    String(
      typeof segment === "object" && segment !== null ? segment.key : segment,
    ),
  );
}

function isNullUnionBranch(branch: readonly ValidationIssueLike[]): boolean {
  if (branch.length !== 1) return false;
  const issue = branch[0];
  if (!issue) return false;
  return (
    extractPathSegments(issue.path).length === 0 &&
    (issue.expected === "null" || issue.type === "null")
  );
}

function unwrapValidationIssue(
  issue: ValidationIssueLike,
  stripTransportRoot: boolean,
): SanitizedValidationIssue[] {
  const segments = extractPathSegments(issue.path);
  const isBodyRoot =
    segments.length === 0 || (segments.length === 1 && segments[0] === "body");
  if (
    stripTransportRoot &&
    issue.code === "invalid_union" &&
    isBodyRoot &&
    isUnknownArray(issue.errors)
  ) {
    const branches = issue.errors
      .filter(isUnknownArray)
      .map((branch) => branch.filter(isValidationIssueLike));
    const nonNullBranches = branches.filter(
      (branch) => !isNullUnionBranch(branch),
    );
    const singleBranch = nonNullBranches[0];
    if (
      branches.length >= 2 &&
      nonNullBranches.length === 1 &&
      singleBranch &&
      singleBranch.length > 0
    ) {
      const childStrip = segments.length === 0;
      return singleBranch.flatMap((child) =>
        unwrapValidationIssue(child, childStrip),
      );
    }
  }
  const effective =
    stripTransportRoot && TRANSPORT_ROOT_SEGMENTS.has(segments[0] ?? "")
      ? segments.slice(1)
      : segments;
  return [
    {
      path: effective.join("."),
      code:
        typeof issue.code === "string" && issue.code.length > 0
          ? issue.code
          : "invalid_value",
      message: issue.message,
    },
  ];
}

function sanitizeValidationIssues(
  issues: ValidationError["issues"],
  stripTransportRoot: boolean,
): SanitizedValidationIssue[] {
  return issues.flatMap((issue) =>
    unwrapValidationIssue(issue, stripTransportRoot),
  );
}

function queryIssueKeys(issues: ValidationError["issues"]): Set<string> {
  return new Set(
    issues.flatMap((issue) => {
      const [root, key] = extractPathSegments(issue.path);
      return root === "query" && key ? [key] : [];
    }),
  );
}

async function normalizeInputValidationFailure(
  validationError: ValidationError,
  context: OrpcHttpContext,
): Promise<OrpcNormalizedFailure> {
  const rawMethod = context.c.req.method.toUpperCase();
  const method = rawMethod === "HEAD" ? "GET" : rawMethod;
  const reqPath = context.c.req.path;
  const qKeys = queryIssueKeys(validationError.issues);

  if (
    [...qKeys].some((key) => PAGINATION_QUERY_KEYS.has(key)) ||
    (method === "GET" &&
      (AUDIT_LOGS_PATH_RE.test(reqPath) ||
        KB_FEEDBACK_PATH_RE.test(reqPath) ||
        KB_LEDGERS_PATH_RE.test(reqPath) ||
        KB_REQUESTS_PATH_RE.test(reqPath)))
  ) {
    if (method === "GET") {
      try {
        if (WORKSPACE_KBS_PATH_RE.test(reqPath)) {
          await context.authService.assertWorkspacePermission(
            actorOf(context),
            context.c.req.param("wsId") ?? "",
            "kb:read",
          );
        } else if (WORKSPACE_API_KEYS_PATH_RE.test(reqPath)) {
          await context.kbService.requireWorkspacePermission(
            actorOf(context),
            context.c.req.param("wsId") ?? "",
            "apikey:manage",
          );
        } else if (KB_SYNC_CONNECTIONS_PATH_RE.test(reqPath)) {
          await context.kbService.requireKbPermission(
            actorOf(context),
            context.c.req.param("kbId") ?? "",
            "sync:read",
          );
        } else if (KB_PAGE_HISTORY_PATH_RE.test(reqPath)) {
          await context.kbService.requireKbPermission(
            actorOf(context),
            context.c.req.param("kbId") ?? "",
            "kb:read",
          );
          const rawPagePath = context.c.req.query("path") || undefined;
          if (rawPagePath) normalizePagePath(rawPagePath);
        }
      } catch (permissionError) {
        return normalizeOrpcFailure(permissionError, context);
      }
    }
    try {
      parsePaginationQuery(context.c.req.url);
    } catch (paginationError) {
      return normalizeOrpcFailure(paginationError, context);
    }
  }

  if (
    (method === "GET" || method === "DELETE") &&
    KB_PAGE_CONTENT_PATH_RE.test(reqPath) &&
    !context.c.req.query("path")
  ) {
    return normalizeOrpcFailure(
      badRequest("Query parameter 'path' is required."),
      context,
    );
  }

  if (
    method === "GET" &&
    KB_PAGE_DIFF_PATH_RE.test(reqPath) &&
    (!context.c.req.query("path") || !context.c.req.query("from"))
  ) {
    return normalizeOrpcFailure(
      badRequest("Query parameters 'path' and 'from' are required."),
      context,
    );
  }

  if (
    method === "GET" &&
    KB_REQUESTS_PATH_RE.test(reqPath) &&
    (qKeys.has("status") || qKeys.has("scope"))
  ) {
    const statusResult = RequestStatusSchema.optional().safeParse(
      context.c.req.query("status"),
    );
    if (!statusResult.success) {
      return normalizeOrpcFailure(statusResult.error, context);
    }
    const scopeResult = REQUEST_SCOPE_SCHEMA.optional().safeParse(
      context.c.req.query("scope"),
    );
    if (!scopeResult.success) {
      return normalizeOrpcFailure(scopeResult.error, context);
    }
  }

  if (
    method === "GET" &&
    AUDIT_LOGS_PATH_RE.test(reqPath) &&
    (qKeys.has("role") || qKeys.has("authType"))
  ) {
    return normalizeOrpcFailure(
      badRequest("Invalid audit role or authType."),
      context,
    );
  }

  if (
    method === "GET" &&
    KB_FEEDBACK_PATH_RE.test(reqPath) &&
    (qKeys.has("status") || qKeys.has("rating"))
  ) {
    const status = context.c.req.query("status")?.trim();
    if (status && status !== "pending") {
      const statusResult = ChatGovernanceStatusSchema.safeParse(status);
      if (!statusResult.success) {
        return normalizeOrpcFailure(statusResult.error, context);
      }
    }
    const rating = context.c.req.query("rating")?.trim();
    if (rating) {
      const ratingResult = ChatFeedbackRatingSchema.safeParse(rating);
      if (!ratingResult.success) {
        return normalizeOrpcFailure(ratingResult.error, context);
      }
    }
  }

  if (
    method === "GET" &&
    KB_LEDGERS_PATH_RE.test(reqPath) &&
    qKeys.has("status")
  ) {
    const status = context.c.req.query("status")?.trim() || undefined;
    const statusResult =
      VerificationLedgerStatusSchema.optional().safeParse(status);
    if (!statusResult.success) {
      return normalizeOrpcFailure(statusResult.error, context);
    }
  }

  if (
    method === "GET" &&
    KB_BUSINESS_GRAPH_PATH_RE.test(reqPath) &&
    qKeys.has("direction")
  ) {
    const rawIncludeWorkspace = context.c.req.query("includeWorkspace");
    const normalizedBool = rawIncludeWorkspace?.trim().toLowerCase();
    let includeWorkspace: boolean | undefined;
    if (normalizedBool) {
      if (normalizedBool === "true" || normalizedBool === "1") {
        includeWorkspace = true;
      } else if (normalizedBool === "false" || normalizedBool === "0") {
        includeWorkspace = false;
      } else {
        return normalizeOrpcFailure(
          badRequest(
            `Invalid boolean query parameter "includeWorkspace": "${rawIncludeWorkspace}".`,
          ),
          context,
        );
      }
    }
    const rawDepth = context.c.req.query("depth");
    const normalizedDepth = rawDepth?.trim();
    let depth: number | undefined;
    if (normalizedDepth) {
      if (!/^\d+$/u.test(normalizedDepth)) {
        return normalizeOrpcFailure(
          badRequest(`Invalid integer query parameter "depth": "${rawDepth}".`),
          context,
        );
      }
      depth = Number.parseInt(normalizedDepth, 10);
    }
    const parseCsv = (key: string): string[] | undefined => {
      const items = (context.c.req.queries(key) ?? [])
        .flatMap((value) => value.split(","))
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      return items.length > 0 ? items : undefined;
    };
    const result = BusinessGraphQuerySchema.safeParse(
      Object.fromEntries(
        Object.entries({
          includeWorkspace,
          kbIds: parseCsv("kbIds"),
          rootId: context.c.req.query("rootId")?.trim() || undefined,
          depth,
          direction: context.c.req.query("direction")?.trim() || undefined,
          edgeTypes: parseCsv("edgeTypes"),
          nodeKinds: parseCsv("nodeKinds"),
        }).filter(([, value]) => value !== undefined),
      ),
    );
    if (!result.success) {
      return normalizeOrpcFailure(result.error, context);
    }
  }

  if (
    method === "POST" &&
    SYNC_DRAFT_BROWSE_PATH_RE.test(reqPath) &&
    typeof validationError.invalidData === "object" &&
    validationError.invalidData !== null &&
    "body" in validationError.invalidData
  ) {
    const parsed = BrowseSyncResourcesInputSchema.safeParse(
      validationError.invalidData.body,
    );
    if (!parsed.success) {
      return normalizeOrpcFailure(parsed.error, context);
    }
    if (!parsed.data.type || !parsed.data.config) {
      try {
        await context.kbService.requireKbPermission(
          actorOf(context),
          context.c.req.param("kbId") ?? "",
          "sync:manage",
        );
      } catch (permissionError) {
        return normalizeOrpcFailure(permissionError, context);
      }
      return normalizeOrpcFailure(
        badRequest("type and config are required to browse resources."),
        context,
      );
    }
  }

  const issues = sanitizeValidationIssues(validationError.issues, true);
  return toFailure(
    {
      status: 400,
      code: "validation_error",
      message: "Request validation failed.",
      details: { issues },
      isOperational: true,
    },
    context,
  );
}

function isStandardErrorEnvelope(
  value: unknown,
): value is StandardErrorEnvelope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  if (!("error" in value)) return false;
  const inner = value.error;
  if (typeof inner !== "object" || inner === null || Array.isArray(inner)) {
    return false;
  }
  return (
    "code" in inner &&
    typeof inner.code === "string" &&
    ERROR_CODE_SET.has(inner.code) &&
    "message" in inner &&
    typeof inner.message === "string" &&
    inner.message.length > 0
  );
}

function traceOf(context: OrpcHttpContext) {
  return {
    requestId: context.c.get("requestId"),
    traceId: context.c.get("traceId"),
  };
}

function toFailure(
  normalized: NormalizedError,
  context: OrpcHttpContext,
): OrpcNormalizedFailure {
  return {
    status: normalized.status,
    envelope: buildStandardErrorEnvelope(normalized, traceOf(context)),
    isOperational: normalized.isOperational,
  };
}

export async function normalizeOrpcFailure(
  error: unknown,
  context: OrpcHttpContext,
): Promise<OrpcNormalizedFailure> {
  if (
    error instanceof NormalizedOrpcError &&
    isStandardErrorEnvelope(error.data)
  ) {
    const status = ORPC_CODE_TO_STATUS.get(error.code) ?? 500;
    return {
      status,
      envelope: error.data,
      isOperational: status < 500,
    };
  }

  if (error instanceof ORPCError && error.cause instanceof ValidationError) {
    if (error.code === "BAD_REQUEST") {
      return normalizeInputValidationFailure(error.cause, context);
    }
    const issues = sanitizeValidationIssues(error.cause.issues, false);
    context.logger.error("orpc_output_validation_failed", {
      method: context.c.req.method,
      path: context.c.req.path,
      issues,
    });
    return toFailure(
      {
        status: 500,
        code: "internal_error",
        message: "Internal server error.",
        isOperational: false,
      },
      context,
    );
  }

  if (error instanceof ORPCError && error.code === "BAD_REQUEST") {
    if (error.cause instanceof AppError) {
      return normalizeOrpcFailure(error.cause, context);
    }
    if (
      error.cause instanceof SyntaxError ||
      error.message.startsWith("Malformed request.")
    ) {
      return toFailure(
        {
          status: 400,
          code: "bad_request",
          message: INVALID_JSON_MESSAGE,
          isOperational: true,
        },
        context,
      );
    }
    return toFailure(
      {
        status: 400,
        code: "bad_request",
        message: error.message || "Bad request.",
        isOperational: true,
      },
      context,
    );
  }

  if (error instanceof PageVersionConflictError) {
    return toFailure(
      {
        status: error.status,
        code: "version_conflict",
        message: error.message,
        currentVersionHash: error.currentVersionHash,
        isOperational: true,
      },
      context,
    );
  }

  if (error instanceof ProposalRequiredError) {
    return toFailure(
      {
        status: error.status,
        code: error.code,
        message: error.message,
        isOperational: true,
      },
      context,
    );
  }

  if (error instanceof ORPCError && error.cause !== undefined) {
    if (
      error.cause instanceof AppError ||
      error.cause instanceof PageVersionConflictError ||
      error.cause instanceof ProposalRequiredError
    ) {
      return normalizeOrpcFailure(error.cause, context);
    }
  }

  const normalized = normalizeError(error);
  if (!normalized.isOperational || normalized.status >= 500) {
    context.logger.error("unhandled_error", {
      method: context.c.req.method,
      path: context.c.req.path,
      code: normalized.code,
      error,
    });
  }
  return toFailure(normalized, context);
}

export async function toOrpcHttpError(
  error: unknown,
  context: OrpcHttpContext,
): Promise<ORPCError<OrpcErrorCode, StandardErrorEnvelope>> {
  const failure = await normalizeOrpcFailure(error, context);
  const code = STATUS_TO_ORPC_CODE.get(failure.status) ?? "HTTP_500";
  return new NormalizedOrpcError(code, {
    message: failure.envelope.error.message,
    data: failure.envelope,
    ...(error instanceof ValidationError ? {} : { cause: error }),
  });
}

export function encodeOrpcErrorResponseBody(
  error: AnyORPCError,
): StandardErrorEnvelope {
  return error instanceof NormalizedOrpcError &&
    isStandardErrorEnvelope(error.data)
    ? error.data
    : FALLBACK_ERROR_ENVELOPE;
}
