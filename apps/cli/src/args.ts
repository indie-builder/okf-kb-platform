export interface CliErrorDetails {
  code?: string;
  requestId?: string;
  traceId?: string;
  status?: number;
}

export class CliError extends Error {
  readonly exitCode: number;
  readonly code?: string;
  readonly requestId?: string;
  readonly traceId?: string;
  readonly status?: number;

  constructor(message: string, exitCode = 1, details?: CliErrorDetails) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
    this.code = details?.code;
    this.requestId = details?.requestId;
    this.traceId = details?.traceId;
    this.status = details?.status;
  }
}

export interface OptionSpec {
  type: "string" | "boolean";
  multiple?: boolean;
  short?: string;
}

export type OptionSchema = Record<string, OptionSpec>;

export interface ParsedArgs {
  positionals: string[];
  strings: Record<string, string>;
  multiStrings: Record<string, string[]>;
  booleans: Record<string, boolean>;
}

export function parseCliArgs(
  argv: readonly string[],
  schema: OptionSchema,
): ParsedArgs {
  const shortMap = new Map<string, string>();
  for (const [name, spec] of Object.entries(schema)) {
    if (spec.short) shortMap.set(spec.short, name);
  }

  const positionals: string[] = [];
  const strings: Record<string, string> = {};
  const multiStrings: Record<string, string[]> = {};
  const booleans: Record<string, boolean> = {};

  let index = 0;
  while (index < argv.length) {
    const token = argv[index];
    if (token === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }

    if (token.startsWith("--")) {
      const eqIndex = token.indexOf("=");
      const rawName = eqIndex === -1 ? token.slice(2) : token.slice(2, eqIndex);
      const inlineValue = eqIndex === -1 ? undefined : token.slice(eqIndex + 1);
      const spec = schema[rawName];
      if (!spec) {
        throw new CliError(`Unknown option: --${rawName}`);
      }
      if (spec.type === "boolean") {
        if (inlineValue !== undefined) {
          booleans[rawName] = inlineValue !== "false" && inlineValue !== "0";
        } else {
          booleans[rawName] = true;
        }
        index += 1;
        continue;
      }

      const value = inlineValue ?? argv[index + 1];
      if (
        value === undefined ||
        (inlineValue === undefined && value.startsWith("--"))
      ) {
        throw new CliError(`Option --${rawName} requires a value.`);
      }
      if (spec.multiple) {
        const list = multiStrings[rawName] ?? [];
        list.push(value);
        multiStrings[rawName] = list;
      } else {
        strings[rawName] = value;
      }
      index += inlineValue === undefined ? 2 : 1;
      continue;
    }

    if (token.startsWith("-") && token.length === 2) {
      const shortKey = token.slice(1);
      const canonical = shortMap.get(shortKey);
      if (!canonical) {
        throw new CliError(`Unknown option: ${token}`);
      }
      const spec = schema[canonical];
      if (spec.type === "boolean") {
        booleans[canonical] = true;
        index += 1;
        continue;
      }
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new CliError(`Option ${token} requires a value.`);
      }
      if (spec.multiple) {
        const list = multiStrings[canonical] ?? [];
        list.push(value);
        multiStrings[canonical] = list;
      } else {
        strings[canonical] = value;
      }
      index += 2;
      continue;
    }

    positionals.push(token);
    index += 1;
  }

  return { positionals, strings, multiStrings, booleans };
}

export function maskSecret(secret: string): string {
  if (secret.length <= 8) return "*".repeat(secret.length);
  return `${secret.slice(0, 6)}...${secret.slice(-4)}`;
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function formatTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const widths = headers.map((header, col) =>
    Math.max(header.length, ...rows.map((row) => (row[col] ?? "").length)),
  );
  const renderRow = (cells: readonly string[]): string =>
    cells
      .map((cell, col) => cell.padEnd(widths[col]))
      .join("  ")
      .trimEnd();

  const separator = widths.map((width) => "-".repeat(width)).join("  ");
  return [
    renderRow(headers),
    separator,
    ...rows.map((row) => renderRow(row)),
  ].join("\n");
}

export function parsePositiveInt(raw: string, flagName: string): number {
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0 || String(value) !== raw.trim()) {
    throw new CliError(`Option --${flagName} must be a positive integer.`);
  }
  return value;
}

export type SortOrder = "asc" | "desc";

export function parseSortOrder(raw: string): SortOrder {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "asc" || normalized === "desc") {
    return normalized;
  }
  throw new CliError(
    `Invalid --sort-order "${raw}". Expected "asc" or "desc".`,
  );
}

export function formatPaginationFooter(pagination: {
  page: number;
  totalPages: number;
  total: number;
}): string {
  return `Page ${pagination.page}/${pagination.totalPages} (total ${pagination.total})`;
}

export function extractGlobalOptions(argv: readonly string[]): {
  timeoutMs?: number;
  rest: string[];
} {
  const rest: string[] = [];
  let timeoutMs: number | undefined;
  let index = 0;

  while (index < argv.length) {
    const token = argv[index];
    if (token === "--") {
      rest.push(...argv.slice(index));
      break;
    }
    if (token === "--timeout") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new CliError(
          "Option --timeout requires a value in milliseconds.",
        );
      }
      timeoutMs = parsePositiveInt(value, "timeout");
      index += 2;
      continue;
    }
    if (token.startsWith("--timeout=")) {
      timeoutMs = parsePositiveInt(token.slice("--timeout=".length), "timeout");
      index += 1;
      continue;
    }
    rest.push(token);
    index += 1;
  }

  return { ...(timeoutMs !== undefined ? { timeoutMs } : {}), rest };
}
