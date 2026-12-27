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

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/u;
const ZERO_TRACE = "0".repeat(32);
const ZERO_SPAN = "0".repeat(16);

export const requestContextStorage =
  new AsyncLocalStorage<RequestTraceContext>();
export const getRequestContext = () => requestContextStorage.getStore();
export const runWithRequestContext = <T>(
  context: RequestTraceContext,
  fn: () => T,
): T => requestContextStorage.run(context, fn);

export function updateRequestContext(
  patch: Partial<
    Pick<RequestTraceContext, "workspaceId" | "actorKeyId" | "actorRole">
  >,
): void {
  const cur = requestContextStorage.getStore();
  if (!cur) return;
  if (patch.workspaceId !== undefined) cur.workspaceId = patch.workspaceId;
  if (patch.actorKeyId !== undefined) cur.actorKeyId = patch.actorKeyId;
  if (patch.actorRole !== undefined) cur.actorRole = patch.actorRole;
}

export const generateTraceId = () => randomNonZeroHex(16);
export const generateSpanId = () => randomNonZeroHex(8);

export function parseTraceparent(
  header: string | null | undefined,
): ParsedTraceparent | null {
  const m = header ? TRACEPARENT_RE.exec(header.trim().toLowerCase()) : null;
  if (!m || m[1] === ZERO_TRACE || m[2] === ZERO_SPAN) return null;
  return { version: "00", traceId: m[1], parentSpanId: m[2], traceFlags: m[3] };
}

export const formatTraceparent = (
  traceId: string,
  spanId: string,
  traceFlags = "01",
) => `00-${traceId}-${spanId}-${traceFlags}`;

function randomNonZeroHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < 4; i += 1) {
    crypto.getRandomValues(bytes);
    if (bytes.some((b) => b !== 0)) return Buffer.from(bytes).toString("hex");
  }
  bytes[byteLength - 1] = 1;
  return Buffer.from(bytes).toString("hex");
}
