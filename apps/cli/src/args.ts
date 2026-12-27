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

let noColorFlag = false;

export function setNoColor(disabled: boolean): void {
  noColorFlag = disabled;
}

export function isColorEnabled(): boolean {
  if (noColorFlag) return false;
  if (process.env.NO_COLOR !== undefined) return false;
  return Boolean(process.stdout.isTTY);
}

const ANSI_ESCAPE_PATTERN = new RegExp(
  `${String.fromCharCode(0x1b)}\\[[0-9;]*m`,
  "gu",
);

function isZeroWidthCodePoint(code: number): boolean {
  return (
    code === 0 ||
    code === 0x200b ||
    code === 0x200c ||
    code === 0x200d ||
    code === 0xfeff ||
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x1ab0 && code <= 0x1aff) ||
    (code >= 0x1dc0 && code <= 0x1dff) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe00 && code <= 0xfe0f) ||
    (code >= 0xfe20 && code <= 0xfe2f)
  );
}

function isWideCodePoint(code: number): boolean {
  return (
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0x303e) ||
      (code >= 0x3040 && code <= 0x33ff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x4e00 && code <= 0xa4cf) ||
      (code >= 0xa960 && code <= 0xa97f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6b) ||
      (code >= 0xff01 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1f9ff) ||
      (code >= 0x20000 && code <= 0x3fffd))
  );
}

export function displayWidth(text: string): number {
  const stripped = text.replace(ANSI_ESCAPE_PATTERN, "");
  let width = 0;
  for (const char of stripped) {
    const code = char.codePointAt(0);
    if (code === undefined || isZeroWidthCodePoint(code)) continue;
    width += isWideCodePoint(code) ? 2 : 1;
  }
  return width;
}

function padEndDisplay(text: string, targetWidth: number): string {
  const padding = targetWidth - displayWidth(text);
  return padding > 0 ? `${text}${" ".repeat(padding)}` : text;
}

export function formatTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const widths = headers.map((header, col) =>
    Math.max(
      displayWidth(header),
      ...rows.map((row) => displayWidth(row[col] ?? "")),
    ),
  );
  const renderRow = (cells: readonly string[]): string =>
    cells
      .map((cell, col) => padEndDisplay(cell, widths[col]))
      .join("  ")
      .trimEnd();

  const separator = widths.map((width) => "-".repeat(width)).join("  ");
  return [
    renderRow(headers),
    separator,
    ...rows.map((row) => renderRow(row)),
  ].join("\n");
}

export function parseByteSize(raw: string, flagName: string): number {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([kmg]?i?b?)?\s*$/iu.exec(raw);
  if (!match) {
    throw new CliError(
      `Option --${flagName} must be a positive byte size (e.g. 5242880, 10MB, 512KB).`,
    );
  }
  const amount = Number.parseFloat(match[1]);
  const unit = (match[2] ?? "").toLowerCase();
  const multipliers: Record<string, number> = {
    "": 1,
    b: 1,
    k: 1024,
    kb: 1024,
    kib: 1024,
    m: 1024 * 1024,
    mb: 1024 * 1024,
    mib: 1024 * 1024,
    g: 1024 * 1024 * 1024,
    gb: 1024 * 1024 * 1024,
    gib: 1024 * 1024 * 1024,
  };
  const multiplier = multipliers[unit];
  const bytes = Math.floor(amount * (multiplier ?? 0));
  if (!Number.isFinite(bytes) || bytes <= 0) {
    throw new CliError(`Option --${flagName} must be a positive byte size.`);
  }
  return bytes;
}

export async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(
      typeof chunk === "string"
        ? Buffer.from(chunk, "utf8")
        : Buffer.from(chunk),
    );
  }
  return Buffer.concat(chunks).toString("utf8");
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
  noColor?: boolean;
  rest: string[];
} {
  const rest: string[] = [];
  let timeoutMs: number | undefined;
  let noColor = false;
  let index = 0;

  while (index < argv.length) {
    const token = argv[index];
    if (token === "--") {
      rest.push(...argv.slice(index));
      break;
    }
    if (token === "--no-color") {
      noColor = true;
      index += 1;
      continue;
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

  return {
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(noColor ? { noColor: true } : {}),
    rest,
  };
}
