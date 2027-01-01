import { oc } from "@orpc/contract";
import { type JsonSchema, type OpenAPIV3_2, openapi } from "@orpc/openapi";
import { z } from "zod";
import { StandardErrorEnvelopeSchema } from "../common.js";

export function namedSchema<T extends z.ZodType>(id: string, schema: T): T {
  return schema.meta({ id });
}

export const ORPC_ERROR_STATUSES = {
  HTTP_400: 400,
  HTTP_401: 401,
  HTTP_403: 403,
  HTTP_404: 404,
  HTTP_409: 409,
  HTTP_412: 412,
  HTTP_413: 413,
  HTTP_422: 422,
  HTTP_429: 429,
  HTTP_500: 500,
  HTTP_502: 502,
  HTTP_503: 503,
  HTTP_504: 504,
} as const;

export type OrpcErrorCode = keyof typeof ORPC_ERROR_STATUSES;

const ERROR_MESSAGES: Record<OrpcErrorCode, string> = {
  HTTP_400: "Bad Request",
  HTTP_401: "Unauthorized",
  HTTP_403: "Forbidden",
  HTTP_404: "Not Found",
  HTTP_409: "Conflict",
  HTTP_412: "Precondition Failed",
  HTTP_413: "Payload Too Large",
  HTTP_422: "Unprocessable Entity",
  HTTP_429: "Too Many Requests",
  HTTP_500: "Internal Server Error",
  HTTP_502: "Bad Gateway",
  HTTP_503: "Service Unavailable",
  HTTP_504: "Gateway Timeout",
};

export interface StandardErrorEntry {
  readonly message: string;
  readonly data: typeof StandardErrorEnvelopeSchema;
}

export function withErrors<const T extends readonly OrpcErrorCode[]>(
  ...codes: T
): Record<T[number], StandardErrorEntry> {
  return Object.fromEntries(
    codes.map((code) => [
      code,
      {
        message: ERROR_MESSAGES[code],
        data: StandardErrorEnvelopeSchema,
      },
    ]),
  ) as Record<T[number], StandardErrorEntry>;
}

export const ORPC_COMMON_ERRORS = withErrors(
  "HTTP_400",
  "HTTP_401",
  "HTTP_403",
  "HTTP_404",
  "HTTP_409",
  "HTTP_422",
  "HTTP_429",
  "HTTP_500",
  "HTTP_504",
);

export const v1Contract = oc
  .meta(openapi({ prefix: "/api/v1", inputStructure: "detailed" }))
  .errors(ORPC_COMMON_ERRORS);

export const publicV1Contract = v1Contract.meta(
  openapi({ spec: (op) => ({ ...op, security: [] }) }),
);

export const v1MutationContract = v1Contract.errors(withErrors("HTTP_413"));

export const publicV1MutationContract = publicV1Contract.errors(
  withErrors("HTTP_413"),
);

export const IdempotencyHeadersSchema = z.object({
  "idempotency-key": z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]{1,128}$/)
    .meta({
      description:
        "Optional idempotency key (1-128 alphanumeric, '.', '_', ':', or '-' characters) for safe POST retry deduplication",
    })
    .optional(),
});

export type IdempotencyHeaders = z.infer<typeof IdempotencyHeadersSchema>;

const IDEMPOTENCY_REPLAYED_HEADER: OpenAPIV3_2.HeaderObject = {
  description:
    "Set to 'true' when the response was replayed from a prior request with the same Idempotency-Key",
  schema: {
    type: "string",
    enum: ["true"],
  },
};

export function withIdempotencyResponseHeader(
  op: OpenAPIV3_2.OperationObject,
): OpenAPIV3_2.OperationObject {
  if (!op.responses) return op;
  const responses: OpenAPIV3_2.ResponsesObject = Object.fromEntries(
    Object.entries(op.responses).map(([status, resp]) => {
      const code = Number(status);
      if (
        !/^\d{3}$/u.test(status) ||
        code < 200 ||
        code >= 500 ||
        !resp ||
        "$ref" in resp
      ) {
        return [status, resp];
      }
      return [
        status,
        {
          ...resp,
          headers: {
            ...resp.headers,
            "Idempotency-Replayed": IDEMPOTENCY_REPLAYED_HEADER,
          },
        },
      ];
    }),
  );
  return { ...op, responses };
}

export const optionalJsonBody = <T extends z.ZodType>(schema: T) =>
  z.union([schema, z.null()]).optional();

export function optionalTrimmedEnumQuery<
  const T extends readonly [string, ...string[]],
>(values: T) {
  const escaped = values
    .map((v) => v.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("|");
  return z
    .string()
    .regex(new RegExp(`^\\s*(?:${escaped})?\\s*$`))
    .meta({
      description: `Optional filter (${values.join(" | ")}); blank or whitespace-only values are ignored`,
      examples: [...values],
    })
    .optional();
}

const PAGINATION_PAGE_RE = /^\s*0*(?:[1-9]\d{0,5}|1000000)\s*$/;
const PAGINATION_PAGE_SIZE_RE = /^\s*0*(?:[1-9]\d?|100)\s*$/;
const PAGINATION_OFFSET_RE =
  /^\s*(?:0+(?:[1-9]\d{0,5}|1000000)?|[1-9]\d{0,5}|1000000)\s*$/;
const PAGINATION_SORT_ORDER_RE = /^\s*(?:[aA][sS][cC]|[dD][eE][sS][cC])?\s*$/;

const PaginationQueryBaseSchema = z.object({
  page: z
    .string()
    .meta({
      description:
        "1-based page number (integer between 1 and 1000000); ignored when offset or a non-empty cursor is supplied",
    })
    .optional(),
  pageSize: z
    .string()
    .regex(PAGINATION_PAGE_SIZE_RE)
    .meta({
      description: "Number of items per page (integer between 1 and 100)",
    })
    .optional(),
  limit: z
    .string()
    .meta({
      description:
        "Alias for pageSize (integer between 1 and 100); ignored when pageSize is supplied",
    })
    .optional(),
  offset: z
    .string()
    .meta({
      description:
        "0-based item offset (integer between 0 and 1000000); ignored when a non-empty cursor is supplied",
    })
    .optional(),
  cursor: z
    .string()
    .meta({
      description:
        "Opaque pagination cursor encoding a 0-based item offset; takes precedence over offset and page when non-empty after trimming",
    })
    .optional(),
  q: z.string().optional(),
  sortBy: z.string().optional(),
  sortOrder: z
    .string()
    .regex(PAGINATION_SORT_ORDER_RE)
    .meta({
      description: "Sort direction ('asc' or 'desc', case-insensitive)",
      examples: ["asc", "desc"],
    })
    .optional(),
});

function validatePaginationPrecedence(
  value: {
    page?: string;
    pageSize?: string;
    limit?: string;
    offset?: string;
    cursor?: string;
  },
  ctx: z.RefinementCtx,
): void {
  if (
    value.pageSize === undefined &&
    value.limit !== undefined &&
    !PAGINATION_PAGE_SIZE_RE.test(value.limit)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["limit"],
      message: "Query parameter 'limit' must be an integer between 1 and 100.",
    });
  }
  const hasCursor =
    value.cursor !== undefined && value.cursor.trim().length > 0;
  if (!hasCursor) {
    if (value.offset !== undefined) {
      if (!PAGINATION_OFFSET_RE.test(value.offset)) {
        ctx.addIssue({
          code: "custom",
          path: ["offset"],
          message:
            "Query parameter 'offset' must be an integer between 0 and 1000000.",
        });
      }
    } else if (
      value.page !== undefined &&
      !PAGINATION_PAGE_RE.test(value.page)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["page"],
        message:
          "Query parameter 'page' must be an integer between 1 and 1000000.",
      });
    }
  }
}

export const PaginationQuerySchema = PaginationQueryBaseSchema.superRefine(
  validatePaginationPrecedence,
);

export type ContractPaginationQuery = z.infer<typeof PaginationQuerySchema>;

export const PageAlignedPaginationQuerySchema =
  PaginationQueryBaseSchema.extend({
    offset: z
      .string()
      .meta({
        description:
          "0-based item offset (integer between 0 and 1000000); converted to a page-aligned 1-based page number (page = Math.floor(offset / pageSize) + 1) rather than an arbitrary intra-page offset; ignored when a non-empty cursor is supplied",
      })
      .optional(),
    cursor: z
      .string()
      .meta({
        description:
          "Opaque pagination cursor encoding a 0-based item offset; converted to a page-aligned 1-based page number (page = Math.floor(offset / pageSize) + 1) rather than an arbitrary intra-page offset; takes precedence over offset and page when non-empty after trimming",
      })
      .optional(),
  }).superRefine(validatePaginationPrecedence);

export type PageAlignedPaginationQuery = z.infer<
  typeof PageAlignedPaginationQuerySchema
>;

export const OkfActorEventWireSchema = namedSchema(
  "OkfActorEventWire",
  z.object({
    by: z.string().min(1),
    at: z.string().min(1).optional(),
    note: z.string().optional(),
  }),
);

export type OkfActorEventWire = z.infer<typeof OkfActorEventWireSchema>;

export const DeletedResponseSchema = namedSchema(
  "DeletedResponse",
  z.object({ deleted: z.literal(true) }),
);

export type DeletedResponse = z.infer<typeof DeletedResponseSchema>;

export type NativeHttpMethod =
  "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

export type NativeOperationScope = "versioned" | "non-versioned";

export type NativeSchema = z.ZodType | JsonSchema;

export interface NativeParameterSpec {
  readonly name: string;
  readonly in: "path" | "query" | "header";
  readonly required?: boolean;
  readonly description?: string;
  readonly schema: NativeSchema;
}

export interface NativeMediaTypeSpec {
  readonly schema?: NativeSchema;
}

export interface NativeRequestBodySpec {
  readonly required?: boolean;
  readonly description?: string;
  readonly content: Readonly<Record<string, NativeMediaTypeSpec>>;
}

export interface NativeHeaderSpec {
  readonly description?: string;
  readonly required?: boolean;
  readonly schema: NativeSchema;
}

export interface NativeResponseSpec {
  readonly description: string;
  readonly content?: Readonly<Record<string, NativeMediaTypeSpec>>;
  readonly headers?: Readonly<Record<string, NativeHeaderSpec>>;
}

export interface NativeOperationSpec {
  readonly method: NativeHttpMethod;
  readonly path: `/${string}`;
  readonly scope: NativeOperationScope;
  readonly operationId: string;
  readonly tags: readonly string[];
  readonly summary: string;
  readonly description?: string;
  readonly public?: boolean;
  readonly security?: readonly Readonly<Record<string, readonly string[]>>[];
  readonly reason: string;
  readonly parameters?: readonly NativeParameterSpec[];
  readonly requestBody?: NativeRequestBodySpec;
  readonly responses: Readonly<Record<string, NativeResponseSpec>>;
  readonly errorStatuses?: readonly OrpcErrorCode[];
}
