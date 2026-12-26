import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestTraceContext {
  requestId: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  workspaceId?: string;
  actorKeyId?: string;
  actorRole?: string;
}

export interface ParsedTraceparent {
  version: "00";
  traceId: string;
  parentSpanId: string;
  traceFlags: string;
}

const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/u;
const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_SPAN_ID = "0".repeat(16);

export const requestContextStorage =
  new AsyncLocalStorage<RequestTraceContext>();

export function getRequestContext(): RequestTraceContext | undefined {
  return requestContextStorage.getStore();
}

export function runWithRequestContext<T>(
  context: RequestTraceContext,
  fn: () => T,
): T {
  return requestContextStorage.run(context, fn);
}

export function updateRequestContext(
  patch: Partial<
    Pick<RequestTraceContext, "workspaceId" | "actorKeyId" | "actorRole">
  >,
): void {
  const current = requestContextStorage.getStore();
  if (!current) return;
  if (patch.workspaceId !== undefined) current.workspaceId = patch.workspaceId;
  if (patch.actorKeyId !== undefined) current.actorKeyId = patch.actorKeyId;
  if (patch.actorRole !== undefined) current.actorRole = patch.actorRole;
}

export function generateTraceId(): string {
  return randomNonZeroHex(16);
}

export function generateSpanId(): string {
  return randomNonZeroHex(8);
}

export function parseTraceparent(
  header: string | null | undefined,
): ParsedTraceparent | null {
  if (!header) return null;
  const trimmed = header.trim().toLowerCase();
  const match = TRACEPARENT_PATTERN.exec(trimmed);
  if (!match) return null;
  const [, traceId, parentSpanId, traceFlags] = match;
  if (traceId === ZERO_TRACE_ID || parentSpanId === ZERO_SPAN_ID) {
    return null;
  }
  return {
    version: "00",
    traceId,
    parentSpanId,
    traceFlags,
  };
}

export function formatTraceparent(
  traceId: string,
  spanId: string,
  traceFlags = "01",
): string {
  return `00-${traceId}-${spanId}-${traceFlags}`;
}

function randomNonZeroHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    crypto.getRandomValues(bytes);
    if (bytes.some((byte) => byte !== 0)) {
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  }
  bytes[byteLength - 1] = 1;
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
