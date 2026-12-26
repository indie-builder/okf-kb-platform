import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type {
  Claim,
  ClaimEvidence,
  ClaimOperation,
  GroundingIssue,
  GroundingIssueKind,
  PageClaims,
  ProposedClaimEvidence,
} from "@okf-kb/shared";

export type {
  Claim,
  ClaimEvidence,
  ClaimOperation,
  GroundingIssue,
  GroundingIssueKind,
  PageClaims,
  ProposedClaimEvidence,
};

export const CODE_CLAIMS_SCHEMA_VERSION = 1;
export const REPOSITORY_EVIDENCE_PREFIX = "repo://";
export const DOCUMENT_EVIDENCE_PREFIX = "doc://";
export const WEB_EVIDENCE_PREFIX = "web://";
export const BUILTIN_EXTERNAL_EVIDENCE_SCHEMES = [
  "github",
  "gitlab",
  "feishu",
  "lark",
] as const;

const CORE_EVIDENCE_SCHEMES = new Set(["repo", "doc", "web"]);
const EXTERNAL_URI_SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):\/\//iu;

const RANGE_CONTEXT_LINE_COUNT = 3;
const LINE_RANGE_VERSION_PREFIX = "repo-lines-v1:sha256:";
const LINE_RANGE_VERSION_METADATA_FIELD_COUNT = 7;

export class ClaimsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaimsError";
  }
}

export class EvidenceResourceError extends ClaimsError {
  constructor(message: string) {
    super(message);
    this.name = "EvidenceResourceError";
  }
}

export class EvidenceResolutionError extends ClaimsError {
  constructor(message: string) {
    super(message);
    this.name = "EvidenceResolutionError";
  }
}

export class EvidenceSecurityError extends EvidenceResolutionError {
  constructor(message: string) {
    super(message);
    this.name = "EvidenceSecurityError";
  }
}

export class ClaimSessionError extends ClaimsError {
  constructor(message: string) {
    super(message);
    this.name = "ClaimSessionError";
  }
}

export interface ResolvedEvidence {
  evidence: ClaimEvidence;
  content: string;
}

export interface EvidenceResolver {
  resolve(
    resource: string,
    previousVersion?: string,
  ): Promise<ResolvedEvidence | null>;
}

export interface RepositoryLineRange {
  startLine: number;
  endLine: number;
}

export interface RepositoryEvidenceResource {
  path: string;
  range?: RepositoryLineRange;
}

export interface DocumentEvidenceResource {
  sourceId: string;
  pageNumber?: number;
}

export interface DocumentSourcePage {
  pageNumber: number;
  text: string;
}

export interface DocumentSourceContent {
  text: string;
  pages?: readonly DocumentSourcePage[];
  contentHash?: string;
}

export interface DocumentSourceProvider {
  getDocument(sourceId: string): Promise<DocumentSourceContent | null>;
}

export interface WebEvidenceResource {
  url: string;
}

export interface WebSnapshotContent {
  url: string;
  content: string;
  contentHash?: string;
}

export interface WebSnapshotProvider {
  getSnapshot(url: string): Promise<WebSnapshotContent | null>;
}

export interface ExternalEvidenceResource {
  scheme: string;
  locator: string;
  fragment?: string;
  uri: string;
}

export interface ExternalEvidenceContent {
  content: string;
  contentHash?: string;
  sourceVersion?: string;
}

export interface ExternalSourceProvider {
  getExternalResource(
    uri: string,
    parsed: ExternalEvidenceResource,
  ): Promise<ExternalEvidenceContent | null>;
}

export interface ExternalEvidenceResolverOptions {
  provider: ExternalSourceProvider;
  allowedSchemes?: readonly string[];
}

export interface RepositoryEvidenceResolverOptions {
  rootDir: string;
  isIgnored?: (relativePath: string) => boolean;
}

export interface CompositeEvidenceResolverOptions {
  repository?: EvidenceResolver;
  document?: EvidenceResolver;
  web?: EvidenceResolver;
  external?: EvidenceResolver;
  customResolvers?: ReadonlyMap<string, EvidenceResolver>;
}

export interface ApplyClaimOperationsInput {
  claims: readonly Claim[];
  operations: readonly ClaimOperation[];
  resolver: EvidenceResolver;
  createClaimId?: () => string;
}

export interface ClaimsPreflightStore {
  discoverPages(): Promise<string[]>;
  discoverClaimPages(): Promise<string[]>;
  loadPageClaims(page: string): Promise<PageClaims | null>;
}

export interface ClaimsPreflightResult {
  issues: GroundingIssue[];
  persisted: Map<string, PageClaims>;
  orphanPages: string[];
}

interface LineRangeVersionMetadata {
  selectedLineCount: number;
  firstSelectedLineHash: string;
  lastSelectedLineHash: string;
  precedingContextLineCount: number;
  precedingContextHash: string;
  followingContextLineCount: number;
  followingContextHash: string;
}

interface ParsedLineRangeVersion {
  contentHash: string;
  metadata: LineRangeVersionMetadata;
}

interface SourceLineSpan {
  startIndex: number;
  endIndexExclusive: number;
}

interface ResolveLineRangeEvidenceInput {
  resource: string;
  source: string;
  startLine: number;
  endLine: number;
  previousVersion?: string;
}

export function formatRepositoryEvidenceResource(
  resource: RepositoryEvidenceResource,
): string {
  let encodedPath: string;
  try {
    encodedPath = resource.path
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
  } catch {
    throw new EvidenceResourceError(
      "Repository evidence contains an invalid Unicode sequence.",
    );
  }
  const fragment =
    resource.range === undefined ? undefined : formatLineRange(resource.range);
  const formatted = `${REPOSITORY_EVIDENCE_PREFIX}${encodedPath}${
    fragment === undefined ? "" : `#${fragment}`
  }`;
  const parsed = parseRepositoryEvidenceResource(formatted);
  if (
    parsed.path !== resource.path ||
    !areLineRangesEqual(parsed.range, resource.range)
  ) {
    throw new EvidenceResourceError(
      `Repository evidence is not normalized: ${formatted}`,
    );
  }
  return formatted;
}

export function parseRepositoryEvidenceResource(
  resource: string,
): RepositoryEvidenceResource {
  if (!resource.startsWith(REPOSITORY_EVIDENCE_PREFIX)) {
    throw new EvidenceResourceError(
      `Unsupported repository evidence resource: ${resource}`,
    );
  }

  const body = resource.slice(REPOSITORY_EVIDENCE_PREFIX.length);
  const fragmentIndex = body.indexOf("#");
  const encodedPath =
    fragmentIndex === -1 ? body : body.slice(0, fragmentIndex);
  const encodedFragment =
    fragmentIndex === -1 ? undefined : body.slice(fragmentIndex + 1);
  if (encodedFragment?.includes("#")) {
    throw new EvidenceResourceError(
      `Evidence resource contains an unescaped fragment delimiter: ${resource}`,
    );
  }

  let decodedPath: string;
  let decodedFragment: string | undefined;
  try {
    decodedPath = decodeURIComponent(encodedPath);
    decodedFragment =
      encodedFragment === undefined
        ? undefined
        : decodeURIComponent(encodedFragment);
  } catch {
    throw new EvidenceResourceError(
      `Evidence resource contains invalid percent encoding: ${resource}`,
    );
  }

  if (
    containsControlCharacter(decodedPath) ||
    (decodedFragment !== undefined && containsControlCharacter(decodedFragment))
  ) {
    throw new EvidenceResourceError(
      `Evidence resource contains a control character: ${resource}`,
    );
  }

  const normalized = path.posix
    .normalize(decodedPath.replace(/\\/gu, "/"))
    .replace(/^\.\//u, "");
  if (
    normalized.length === 0 ||
    normalized === "." ||
    normalized.startsWith("../") ||
    path.posix.isAbsolute(normalized) ||
    /^[a-z]:\//iu.test(normalized)
  ) {
    throw new EvidenceResourceError(
      `Evidence path must remain inside the repository: ${resource}`,
    );
  }
  const normalizedLower = normalized.toLowerCase();
  if (
    normalizedLower === ".git" ||
    normalizedLower.startsWith(".git/") ||
    normalizedLower === "openwiki" ||
    normalizedLower.startsWith("openwiki/")
  ) {
    throw new EvidenceResourceError(
      `Evidence cannot reference Git metadata or generated wiki output: ${resource}`,
    );
  }

  const range =
    decodedFragment === undefined
      ? undefined
      : parseLineRange(decodedFragment, resource);

  return {
    path: normalized,
    ...(range === undefined ? {} : { range }),
  };
}

export function parseDocumentEvidenceResource(
  resource: string,
): DocumentEvidenceResource {
  if (!resource.startsWith(DOCUMENT_EVIDENCE_PREFIX)) {
    throw new EvidenceResourceError(
      `Unsupported document evidence resource: ${resource}`,
    );
  }

  const body = resource.slice(DOCUMENT_EVIDENCE_PREFIX.length);
  const fragmentIndex = body.indexOf("#");
  const encodedSourceId =
    fragmentIndex === -1 ? body : body.slice(0, fragmentIndex);
  const encodedFragment =
    fragmentIndex === -1 ? undefined : body.slice(fragmentIndex + 1);
  if (encodedFragment?.includes("#")) {
    throw new EvidenceResourceError(
      `Document evidence contains an unescaped fragment delimiter: ${resource}`,
    );
  }

  let sourceId: string;
  let decodedFragment: string | undefined;
  try {
    sourceId = decodeURIComponent(encodedSourceId).trim();
    decodedFragment =
      encodedFragment === undefined
        ? undefined
        : decodeURIComponent(encodedFragment).trim();
  } catch {
    throw new EvidenceResourceError(
      `Document evidence contains invalid percent encoding: ${resource}`,
    );
  }

  if (
    !sourceId ||
    sourceId.includes("/") ||
    sourceId.includes("\\") ||
    sourceId === "." ||
    sourceId === ".." ||
    containsControlCharacter(sourceId)
  ) {
    throw new EvidenceResourceError(
      `Document evidence sourceId is invalid: ${resource}`,
    );
  }

  if (decodedFragment === undefined) {
    return { sourceId };
  }

  const match = /^page-([1-9]\d*)$/u.exec(decodedFragment);
  if (!match) {
    throw new EvidenceResourceError(
      `Document evidence fragment must match #page-N: ${resource}`,
    );
  }
  const pageNumber = Number(match[1]);
  if (!Number.isSafeInteger(pageNumber)) {
    throw new EvidenceResourceError(
      `Document evidence page number exceeds safe integer bounds: ${resource}`,
    );
  }
  return { sourceId, pageNumber };
}

export function formatDocumentEvidenceResource(
  resource: DocumentEvidenceResource,
): string {
  const encodedId = encodeURIComponent(resource.sourceId);
  const formatted =
    resource.pageNumber === undefined
      ? `${DOCUMENT_EVIDENCE_PREFIX}${encodedId}`
      : `${DOCUMENT_EVIDENCE_PREFIX}${encodedId}#page-${resource.pageNumber}`;
  parseDocumentEvidenceResource(formatted);
  return formatted;
}

export function parseWebEvidenceResource(
  resource: string,
): WebEvidenceResource {
  if (!resource.startsWith(WEB_EVIDENCE_PREFIX)) {
    throw new EvidenceResourceError(
      `Unsupported web evidence resource: ${resource}`,
    );
  }

  const rawTarget = resource.slice(WEB_EVIDENCE_PREFIX.length).trim();
  if (!rawTarget || containsControlCharacter(rawTarget)) {
    throw new EvidenceResourceError(`Web evidence URL is invalid: ${resource}`);
  }

  const candidate = /^https?:\/\//iu.test(rawTarget)
    ? rawTarget
    : `https://${rawTarget}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new EvidenceResourceError(
      `Web evidence URL is malformed: ${resource}`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new EvidenceResourceError(
      `Web evidence only supports http and https URLs: ${resource}`,
    );
  }
  parsed.hash = "";
  return { url: parsed.toString() };
}

export function formatWebEvidenceResource(
  resource: WebEvidenceResource,
): string {
  const parsed = parseWebEvidenceResource(
    `${WEB_EVIDENCE_PREFIX}${resource.url}`,
  );
  return `${WEB_EVIDENCE_PREFIX}${parsed.url}`;
}

export function isExternalEvidenceUri(
  resource: string,
  allowedSchemes?: ReadonlySet<string>,
): boolean {
  const match = EXTERNAL_URI_SCHEME_PATTERN.exec(resource);
  if (!match) return false;
  const scheme = match[1].toLowerCase();
  if (CORE_EVIDENCE_SCHEMES.has(scheme)) return false;
  return allowedSchemes ? allowedSchemes.has(scheme) : true;
}

export function parseExternalEvidenceResource(
  resource: string,
  options?: { allowedSchemes?: ReadonlySet<string> },
): ExternalEvidenceResource {
  const match = EXTERNAL_URI_SCHEME_PATTERN.exec(resource);
  if (!match) {
    throw new EvidenceResourceError(
      `Unsupported external evidence resource: ${resource}`,
    );
  }
  const scheme = match[1].toLowerCase();
  if (CORE_EVIDENCE_SCHEMES.has(scheme)) {
    throw new EvidenceResourceError(
      `Core evidence scheme "${scheme}://" cannot be parsed as an external resource: ${resource}`,
    );
  }
  if (options?.allowedSchemes && !options.allowedSchemes.has(scheme)) {
    throw new EvidenceResourceError(
      `External evidence scheme "${scheme}://" is not allowed: ${resource}`,
    );
  }

  const body = resource.slice(match[0].length);
  const fragmentIndex = body.indexOf("#");
  const locator = (
    fragmentIndex === -1 ? body : body.slice(0, fragmentIndex)
  ).trim();
  const fragment =
    fragmentIndex === -1 ? undefined : body.slice(fragmentIndex + 1).trim();

  if (fragment?.includes("#")) {
    throw new EvidenceResourceError(
      `External evidence contains an unescaped fragment delimiter: ${resource}`,
    );
  }
  if (
    !locator ||
    containsControlCharacter(locator) ||
    (fragment !== undefined && containsControlCharacter(fragment))
  ) {
    throw new EvidenceResourceError(
      `External evidence locator or fragment is invalid: ${resource}`,
    );
  }

  const normalizedFragment =
    fragment && fragment.length > 0 ? fragment : undefined;
  const uri = normalizedFragment
    ? `${scheme}://${locator}#${normalizedFragment}`
    : `${scheme}://${locator}`;

  return {
    scheme,
    locator,
    ...(normalizedFragment ? { fragment: normalizedFragment } : {}),
    uri,
  };
}

export function formatExternalEvidenceResource(resource: {
  scheme: string;
  locator: string;
  fragment?: string;
}): string {
  const raw = resource.fragment
    ? `${resource.scheme.toLowerCase()}://${resource.locator}#${resource.fragment}`
    : `${resource.scheme.toLowerCase()}://${resource.locator}`;
  return parseExternalEvidenceResource(raw).uri;
}

export class RepositoryEvidenceResolver implements EvidenceResolver {
  private readonly rootDir: string;
  private realRootDirPromise?: Promise<string>;
  private readonly isIgnored?: (relativePath: string) => boolean;

  constructor(options: RepositoryEvidenceResolverOptions) {
    if (!path.isAbsolute(options.rootDir)) {
      throw new EvidenceResourceError(
        "Repository evidence root must be absolute.",
      );
    }
    this.rootDir = path.resolve(options.rootDir);
    this.isIgnored = options.isIgnored;
  }

  async resolve(
    resource: string,
    previousVersion?: string,
  ): Promise<ResolvedEvidence | null> {
    const parsed = parseRepositoryEvidenceResource(resource);
    const canonicalResource = formatRepositoryEvidenceResource(parsed);
    if (this.isIgnored?.(parsed.path)) {
      throw new EvidenceResourceError(
        `Evidence path is excluded by ignore rules: ${parsed.path}`,
      );
    }

    const absolutePath = this.resolveSafePath(parsed.path);
    let source: string;
    try {
      const metadata = await lstat(absolutePath);
      if (metadata.isSymbolicLink()) {
        throw new EvidenceSecurityError(
          `Evidence cannot reference a symbolic link: ${parsed.path}`,
        );
      }
      if (!metadata.isFile()) {
        return null;
      }
      const realRootDir = await this.getRealRootDir();
      const physicalPath = await realpath(absolutePath);
      const expectedPhysicalPath = path.resolve(realRootDir, parsed.path);
      if (
        !isPathInside(realRootDir, physicalPath) ||
        physicalPath !== expectedPhysicalPath
      ) {
        throw new EvidenceSecurityError(
          `Evidence path traverses a symbolic link or filesystem alias: ${parsed.path}`,
        );
      }
      source = await readFile(physicalPath, "utf8");
    } catch (error) {
      if (isMissingFileError(error)) {
        return null;
      }
      if (error instanceof EvidenceResolutionError) {
        throw error;
      }
      throw new EvidenceResolutionError(
        `Unable to read evidence ${parsed.path}: ${toErrorMessage(error)}`,
      );
    }

    if (!parsed.range) {
      return {
        evidence: {
          resource: canonicalResource,
          version: createHashedVersion("repo-file-v1", source),
        },
        content: source,
      };
    }

    return resolveLineRangeEvidence({
      resource: canonicalResource,
      source,
      startLine: parsed.range.startLine,
      endLine: parsed.range.endLine,
      previousVersion,
    });
  }

  private resolveSafePath(relativePath: string): string {
    const absolutePath = path.resolve(this.rootDir, relativePath);
    const relative = path.relative(this.rootDir, absolutePath);
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new EvidenceResourceError(
        `Evidence path escapes the repository: ${relativePath}`,
      );
    }
    return absolutePath;
  }

  private async getRealRootDir(): Promise<string> {
    this.realRootDirPromise ??= realpath(this.rootDir).catch(
      (error: unknown) => {
        throw new EvidenceSecurityError(
          `Unable to resolve repository root ${this.rootDir}: ${toErrorMessage(error)}`,
        );
      },
    );
    return this.realRootDirPromise;
  }
}

export class DocumentEvidenceResolver implements EvidenceResolver {
  private readonly provider: DocumentSourceProvider;

  constructor(provider: DocumentSourceProvider) {
    this.provider = provider;
  }

  async resolve(resource: string): Promise<ResolvedEvidence | null> {
    const parsed = parseDocumentEvidenceResource(resource);
    const canonicalResource = formatDocumentEvidenceResource(parsed);
    const doc = await this.provider.getDocument(parsed.sourceId);
    if (!doc) return null;

    if (parsed.pageNumber !== undefined) {
      const page = doc.pages?.find(
        (candidate) => candidate.pageNumber === parsed.pageNumber,
      );
      if (page) {
        return {
          evidence: {
            resource: canonicalResource,
            version: createHashedVersion("doc-page-v1", page.text),
          },
          content: page.text,
        };
      }
      if (!doc.pages && parsed.pageNumber === 1) {
        return {
          evidence: {
            resource: canonicalResource,
            version: createHashedVersion("doc-page-v1", doc.text),
          },
          content: doc.text,
        };
      }
      return null;
    }

    const digest = doc.contentHash ?? hashText(doc.text);
    return {
      evidence: {
        resource: canonicalResource,
        version: `doc-v1:sha256:${digest}`,
      },
      content: doc.text,
    };
  }
}

export class WebEvidenceResolver implements EvidenceResolver {
  private readonly provider: WebSnapshotProvider;

  constructor(provider: WebSnapshotProvider) {
    this.provider = provider;
  }

  async resolve(resource: string): Promise<ResolvedEvidence | null> {
    const parsed = parseWebEvidenceResource(resource);
    const canonicalResource = formatWebEvidenceResource(parsed);
    const snapshot = await this.provider.getSnapshot(parsed.url);
    if (!snapshot) return null;

    const digest = snapshot.contentHash ?? hashText(snapshot.content);
    return {
      evidence: {
        resource: canonicalResource,
        version: `web-v1:sha256:${digest}`,
      },
      content: snapshot.content,
    };
  }
}

export class ExternalEvidenceResolver implements EvidenceResolver {
  private readonly provider: ExternalSourceProvider;
  private readonly allowedSchemes?: ReadonlySet<string>;

  constructor(
    providerOrOptions: ExternalSourceProvider | ExternalEvidenceResolverOptions,
  ) {
    if ("provider" in providerOrOptions) {
      this.provider = providerOrOptions.provider;
      this.allowedSchemes = providerOrOptions.allowedSchemes
        ? new Set(
            providerOrOptions.allowedSchemes.map((scheme) =>
              scheme.toLowerCase(),
            ),
          )
        : undefined;
    } else {
      this.provider = providerOrOptions;
    }
  }

  async resolve(resource: string): Promise<ResolvedEvidence | null> {
    const parsed = parseExternalEvidenceResource(resource, {
      allowedSchemes: this.allowedSchemes,
    });
    const baseUri = formatExternalEvidenceResource({
      scheme: parsed.scheme,
      locator: parsed.locator,
    });
    const resolved =
      (await this.provider.getExternalResource(parsed.uri, parsed)) ??
      (parsed.fragment
        ? await this.provider.getExternalResource(baseUri, {
            scheme: parsed.scheme,
            locator: parsed.locator,
            uri: baseUri,
          })
        : null);
    if (!resolved) return null;

    let content = resolved.content;
    if (parsed.fragment) {
      const lineMatch = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/u.exec(parsed.fragment);
      if (lineMatch) {
        const startLine = Number(lineMatch[1]);
        const endLine = Number(lineMatch[2] ?? lineMatch[1]);
        const lines = splitSourceLines(resolved.content);
        const span = toSourceLineSpan(startLine, endLine, lines.length);
        if (!span) return null;
        content = getLineRangeContent(lines, span);
      }
    }

    const digest =
      parsed.fragment && content !== resolved.content
        ? hashText(content)
        : (resolved.contentHash ?? hashText(content));
    return {
      evidence: {
        resource: parsed.uri,
        version: `${parsed.scheme}-v1:sha256:${digest}`,
      },
      content,
    };
  }
}

export class CompositeEvidenceResolver implements EvidenceResolver {
  private readonly resolvers: Map<string, EvidenceResolver>;
  private readonly external?: EvidenceResolver;

  constructor(options: CompositeEvidenceResolverOptions) {
    this.resolvers = new Map<string, EvidenceResolver>();
    if (options.repository) {
      this.resolvers.set(REPOSITORY_EVIDENCE_PREFIX, options.repository);
    }
    if (options.document) {
      this.resolvers.set(DOCUMENT_EVIDENCE_PREFIX, options.document);
    }
    if (options.web) {
      this.resolvers.set(WEB_EVIDENCE_PREFIX, options.web);
    }
    this.external = options.external;
    for (const [prefix, resolver] of options.customResolvers ?? []) {
      this.resolvers.set(prefix, resolver);
    }
  }

  async resolve(
    resource: string,
    previousVersion?: string,
  ): Promise<ResolvedEvidence | null> {
    for (const [prefix, resolver] of this.resolvers) {
      if (resource.startsWith(prefix)) {
        return resolver.resolve(resource, previousVersion);
      }
    }
    if (this.external && isExternalEvidenceUri(resource)) {
      return this.external.resolve(resource, previousVersion);
    }
    throw new EvidenceResourceError(
      `No evidence resolver configured for resource: ${resource}`,
    );
  }
}

export function cacheEvidenceResolver(
  resolver: EvidenceResolver,
): EvidenceResolver {
  const cache = new Map<string, Promise<ResolvedEvidence | null>>();
  return {
    resolve(
      resource: string,
      previousVersion?: string,
    ): Promise<ResolvedEvidence | null> {
      const key = JSON.stringify([resource, previousVersion]);
      const cached = cache.get(key);
      if (cached) return cached;
      const pending = resolver.resolve(resource, previousVersion);
      cache.set(key, pending);
      return pending;
    },
  };
}

export async function applyClaimOperations(
  input: ApplyClaimOperationsInput,
): Promise<Claim[]> {
  if (input.operations.length === 0) {
    throw new ClaimSessionError(
      "A claim mutation requires at least one operation.",
    );
  }

  const createClaimId =
    input.createClaimId ?? (() => `claim_${randomUUID().replaceAll("-", "")}`);
  validateClaims(input.claims);
  const working = cloneClaims(input.claims);
  const reservedIds = new Set(input.claims.map((claim) => claim.id));
  const targetedIds = new Set<string>();
  const resolvedByOperation = new Map<number, ClaimEvidence[]>();
  const resolver = cacheEvidenceResolver(input.resolver);

  for (const operation of input.operations) {
    validateOperation(operation);
    if (operation.op !== "add") {
      if (targetedIds.has(operation.id)) {
        throw new ClaimSessionError(
          `Claim ${operation.id} is targeted more than once in one batch.`,
        );
      }
      targetedIds.add(operation.id);
      if (!reservedIds.has(operation.id)) {
        throw new ClaimSessionError(`Unknown claim id: ${operation.id}`);
      }
    }
  }

  for (const [index, operation] of input.operations.entries()) {
    if (operation.op === "add") {
      resolvedByOperation.set(
        index,
        await resolveEvidenceList(operation.evidence, resolver),
      );
      continue;
    }
    if (operation.op === "confirm" || operation.op === "update") {
      const current = working.find((claim) => claim.id === operation.id);
      if (!current) {
        throw new ClaimSessionError(`Unknown claim id: ${operation.id}`);
      }
      const proposed =
        operation.op === "update" && operation.evidence !== undefined
          ? operation.evidence
          : current.evidence;
      resolvedByOperation.set(
        index,
        await resolveEvidenceList(proposed, resolver),
      );
    }
  }

  for (const [index, operation] of input.operations.entries()) {
    if (operation.op === "add") {
      working.push({
        id: createUniqueClaimId(reservedIds, createClaimId),
        statement: operation.statement.trim(),
        evidence: requireResolvedEvidence(resolvedByOperation, index),
      });
      continue;
    }

    const claimIndex = working.findIndex((claim) => claim.id === operation.id);
    if (claimIndex === -1) {
      throw new ClaimSessionError(`Unknown claim id: ${operation.id}`);
    }
    if (operation.op === "retract") {
      working.splice(claimIndex, 1);
      continue;
    }
    const current = working[claimIndex];
    working[claimIndex] = {
      id: operation.id,
      statement:
        operation.op === "update" && operation.statement !== undefined
          ? operation.statement.trim()
          : current.statement,
      evidence: requireResolvedEvidence(resolvedByOperation, index),
    };
  }

  return cloneClaims(working);
}

export function cloneClaims(claims: readonly Claim[]): Claim[] {
  return claims.map((claim) => ({
    ...claim,
    evidence: claim.evidence.map((evidence) => ({ ...evidence })),
  }));
}

export function createMapClaimsPreflightStore(
  existingPages: readonly string[],
  pageClaimsByPage: ReadonlyMap<string, PageClaims>,
): ClaimsPreflightStore {
  return {
    async discoverPages() {
      return [...existingPages].sort((left, right) =>
        left.localeCompare(right),
      );
    },
    async discoverClaimPages() {
      return [...pageClaimsByPage.keys()].sort((left, right) =>
        left.localeCompare(right),
      );
    },
    async loadPageClaims(page: string) {
      return pageClaimsByPage.get(page) ?? null;
    },
  };
}

export async function runClaimsPreflight(
  store: ClaimsPreflightStore,
  resolver: EvidenceResolver,
): Promise<ClaimsPreflightResult> {
  const pages = await store.discoverPages();
  const persisted = new Map<string, PageClaims>();
  for (const page of pages) {
    const pageClaims = await store.loadPageClaims(page);
    if (pageClaims) {
      persisted.set(page, pageClaims);
    }
  }

  const pageSet = new Set(pages);
  const orphanPages = (await store.discoverClaimPages())
    .filter((page) => !pageSet.has(page))
    .sort((left, right) => left.localeCompare(right));

  const issues: GroundingIssue[] = [];
  const cachedResolver = cacheEvidenceResolver(resolver);

  for (const page of pages) {
    const pageClaims = persisted.get(page);
    if (!pageClaims) continue;

    for (const claim of pageClaims.claims) {
      const changedResources: string[] = [];
      const unresolvedResources: string[] = [];

      for (const evidence of claim.evidence) {
        let current: ResolvedEvidence | null;
        try {
          current = await cachedResolver.resolve(
            evidence.resource,
            evidence.version,
          );
        } catch (error) {
          if (!(error instanceof EvidenceSecurityError)) {
            throw error;
          }
          current = null;
        }
        if (!current) {
          unresolvedResources.push(evidence.resource);
        } else if (current.evidence.version !== evidence.version) {
          changedResources.push(evidence.resource);
        }
      }

      if (unresolvedResources.length > 0) {
        issues.push({
          page,
          kind: "unresolved",
          claimId: claim.id,
          resources: unresolvedResources.sort(),
        });
      } else if (changedResources.length > 0) {
        issues.push({
          page,
          kind: "stale",
          claimId: claim.id,
          resources: changedResources.sort(),
        });
      }
    }
  }

  issues.sort(compareGroundingIssues);
  return { issues, persisted, orphanPages };
}

function compareGroundingIssues(
  left: GroundingIssue,
  right: GroundingIssue,
): number {
  return (
    left.page.localeCompare(right.page) ||
    left.kind.localeCompare(right.kind) ||
    left.claimId.localeCompare(right.claimId)
  );
}

async function resolveEvidenceList(
  evidenceInputs: readonly (ProposedClaimEvidence | ClaimEvidence)[],
  resolver: EvidenceResolver,
): Promise<ClaimEvidence[]> {
  const evidence: ClaimEvidence[] = [];
  const inputResources = new Set<string>();
  const resolvedResources = new Set<string>();
  for (const input of evidenceInputs) {
    if (inputResources.has(input.resource)) {
      throw new ClaimSessionError(`Claim evidence repeats ${input.resource}`);
    }
    inputResources.add(input.resource);
    const previousVersion = "version" in input ? input.version : undefined;
    const resolved = await resolver.resolve(input.resource, previousVersion);
    if (!resolved) {
      throw new ClaimSessionError(
        `Evidence does not resolve: ${input.resource}`,
      );
    }
    validateEvidence(resolved.evidence, "Resolved evidence");
    if (resolvedResources.has(resolved.evidence.resource)) {
      throw new ClaimSessionError(
        `Claim evidence resolves to duplicate resource ${resolved.evidence.resource}`,
      );
    }
    resolvedResources.add(resolved.evidence.resource);
    evidence.push(resolved.evidence);
  }
  return evidence;
}

function validateClaims(claims: readonly Claim[]): void {
  const ids = new Set<string>();
  for (const claim of claims) {
    requireCanonicalNonEmpty(claim.id, "Claim id");
    if (ids.has(claim.id)) {
      throw new ClaimSessionError(`Duplicate claim id: ${claim.id}`);
    }
    ids.add(claim.id);
    requireCanonicalNonEmpty(claim.statement, `Claim ${claim.id} statement`);
    if (claim.evidence.length === 0) {
      throw new ClaimSessionError(
        `Claim ${claim.id} requires at least one evidence resource.`,
      );
    }
    const resources = new Set<string>();
    for (const evidence of claim.evidence) {
      validateEvidence(evidence, `Claim ${claim.id} evidence`);
      if (resources.has(evidence.resource)) {
        throw new ClaimSessionError(
          `Claim ${claim.id} repeats evidence ${evidence.resource}`,
        );
      }
      resources.add(evidence.resource);
    }
  }
}

function validateEvidence(evidence: ClaimEvidence, label: string): void {
  requireCanonicalNonEmpty(evidence.resource, `${label} resource`);
  requireCanonicalNonEmpty(evidence.version, `${label} version`);
}

function requireResolvedEvidence(
  resolvedByOperation: ReadonlyMap<number, ClaimEvidence[]>,
  index: number,
): ClaimEvidence[] {
  const evidence = resolvedByOperation.get(index);
  if (!evidence) {
    throw new ClaimSessionError("Resolved claim evidence is missing.");
  }
  return evidence;
}

function validateOperation(operation: ClaimOperation): void {
  if (operation.op === "retract") {
    requireCanonicalNonEmpty(operation.id, "Retract claim id");
    return;
  }
  if (operation.op === "confirm") {
    requireCanonicalNonEmpty(operation.id, "Confirm claim id");
    return;
  }
  if (operation.op === "update") {
    requireCanonicalNonEmpty(operation.id, "Update claim id");
    if (operation.statement === undefined && operation.evidence === undefined) {
      throw new ClaimSessionError(
        "An update requires a statement or evidence change.",
      );
    }
  }
  if (operation.statement !== undefined && !operation.statement.trim()) {
    throw new ClaimSessionError("Claim statement cannot be empty.");
  }
  if (operation.evidence !== undefined && operation.evidence.length === 0) {
    throw new ClaimSessionError(
      "A claim requires at least one evidence resource.",
    );
  }
  for (const proposed of operation.evidence ?? []) {
    requireCanonicalNonEmpty(proposed.resource, "Proposed evidence resource");
  }
}

function requireCanonicalNonEmpty(value: string, label: string): void {
  if (!value.trim()) {
    throw new ClaimSessionError(`${label} cannot be empty.`);
  }
  if (value !== value.trim()) {
    throw new ClaimSessionError(
      `${label} cannot contain surrounding whitespace.`,
    );
  }
}

function createUniqueClaimId(
  reservedIds: Set<string>,
  createClaimId: () => string,
): string {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const id = createClaimId();
    requireCanonicalNonEmpty(id, "Generated claim id");
    if (!reservedIds.has(id)) {
      reservedIds.add(id);
      return id;
    }
  }
  throw new ClaimSessionError("Unable to allocate a unique claim identifier.");
}

function resolveLineRangeEvidence(
  input: ResolveLineRangeEvidenceInput,
): ResolvedEvidence | null {
  const lines = splitSourceLines(input.source);
  const hintedSpan = toSourceLineSpan(
    input.startLine,
    input.endLine,
    lines.length,
  );
  const previousVersion = input.previousVersion;
  const parsedPreviousVersion = parseLineRangeVersion(previousVersion);

  if (!parsedPreviousVersion || !previousVersion) {
    return hintedSpan
      ? createLineRangeEvidence(input.resource, lines, hintedSpan)
      : null;
  }

  const unchangedSpan = locateUnchangedLineRange(
    lines,
    hintedSpan,
    parsedPreviousVersion,
  );
  if (unchangedSpan) {
    return {
      evidence: {
        resource: formatLineRangeResource(input.resource, unchangedSpan),
        version: previousVersion,
      },
      content: getLineRangeContent(lines, unchangedSpan),
    };
  }

  const changedSpan = locateChangedLineRange(
    lines,
    parsedPreviousVersion.metadata,
  );
  return changedSpan
    ? createLineRangeEvidence(input.resource, lines, changedSpan)
    : null;
}

function splitSourceLines(source: string): string[] {
  const lines: string[] = [];
  let start = 0;
  while (start < source.length) {
    const newline = source.indexOf("\n", start);
    const end = newline === -1 ? source.length : newline + 1;
    lines.push(source.slice(start, end));
    start = end;
  }
  return lines;
}

function toSourceLineSpan(
  startLine: number,
  endLine: number,
  lineCount: number,
): SourceLineSpan | null {
  return endLine <= lineCount
    ? { startIndex: startLine - 1, endIndexExclusive: endLine }
    : null;
}

function createLineRangeEvidence(
  resource: string,
  lines: readonly string[],
  span: SourceLineSpan,
): ResolvedEvidence {
  const content = getLineRangeContent(lines, span);
  return {
    evidence: {
      resource: formatLineRangeResource(resource, span),
      version: formatLineRangeVersion(content, lines, span),
    },
    content,
  };
}

function formatLineRangeResource(
  resource: string,
  span: SourceLineSpan,
): string {
  return formatRepositoryEvidenceResource({
    path: parseRepositoryEvidenceResource(resource).path,
    range: {
      startLine: span.startIndex + 1,
      endLine: span.endIndexExclusive,
    },
  });
}

function locateUnchangedLineRange(
  lines: readonly string[],
  hintedSpan: SourceLineSpan | null,
  previousVersion: ParsedLineRangeVersion,
): SourceLineSpan | null {
  const { metadata } = previousVersion;
  if (
    hintedSpan &&
    hintedSpan.endIndexExclusive - hintedSpan.startIndex ===
      metadata.selectedLineCount &&
    hashText(getLineRangeContent(lines, hintedSpan)) ===
      previousVersion.contentHash
  ) {
    return hintedSpan;
  }

  const matchingSpans: SourceLineSpan[] = [];
  const lineHashes = lines.map((line) => hashText(line));
  for (
    let startIndex = 0;
    startIndex + metadata.selectedLineCount <= lines.length;
    startIndex += 1
  ) {
    const endIndexExclusive = startIndex + metadata.selectedLineCount;
    if (
      lineHashes[startIndex] !== metadata.firstSelectedLineHash ||
      lineHashes[endIndexExclusive - 1] !== metadata.lastSelectedLineHash
    ) {
      continue;
    }
    const candidateSpan = { startIndex, endIndexExclusive };
    if (
      hashText(getLineRangeContent(lines, candidateSpan)) ===
      previousVersion.contentHash
    ) {
      matchingSpans.push(candidateSpan);
    }
  }
  if (matchingSpans.length === 1) {
    return matchingSpans[0];
  }
  const contextMatches = matchingSpans.filter((candidate) =>
    hasMatchingRangeContext(lines, candidate, metadata),
  );
  return contextMatches.length === 1 ? contextMatches[0] : null;
}

function locateChangedLineRange(
  lines: readonly string[],
  metadata: LineRangeVersionMetadata,
): SourceLineSpan | null {
  const startIndexes = findContextBoundaries(
    lines,
    metadata.precedingContextLineCount,
    metadata.precedingContextHash,
    "before",
  );
  const endIndexesExclusive = findContextBoundaries(
    lines,
    metadata.followingContextLineCount,
    metadata.followingContextHash,
    "after",
  );
  const candidateSpans: SourceLineSpan[] = [];
  for (const startIndex of startIndexes) {
    for (const endIndexExclusive of endIndexesExclusive) {
      if (endIndexExclusive > startIndex) {
        candidateSpans.push({ startIndex, endIndexExclusive });
        if (candidateSpans.length > 1) {
          return null;
        }
      }
    }
  }
  return candidateSpans[0] ?? null;
}

function findContextBoundaries(
  lines: readonly string[],
  contextLineCount: number,
  contextHash: string,
  side: "before" | "after",
): number[] {
  if (contextLineCount === 0) {
    return [side === "before" ? 0 : lines.length];
  }
  const boundaryIndexes: number[] = [];
  for (
    let contextStartIndex = 0;
    contextStartIndex + contextLineCount <= lines.length;
    contextStartIndex += 1
  ) {
    if (
      hashText(
        lines
          .slice(contextStartIndex, contextStartIndex + contextLineCount)
          .join(""),
      ) === contextHash
    ) {
      boundaryIndexes.push(
        side === "before"
          ? contextStartIndex + contextLineCount
          : contextStartIndex,
      );
    }
  }
  return boundaryIndexes;
}

function hasMatchingRangeContext(
  lines: readonly string[],
  span: SourceLineSpan,
  metadata: LineRangeVersionMetadata,
): boolean {
  const precedingContextMatches =
    metadata.precedingContextLineCount === 0
      ? span.startIndex === 0
      : span.startIndex >= metadata.precedingContextLineCount &&
        hashText(
          lines
            .slice(
              span.startIndex - metadata.precedingContextLineCount,
              span.startIndex,
            )
            .join(""),
        ) === metadata.precedingContextHash;
  const followingContextMatches =
    metadata.followingContextLineCount === 0
      ? span.endIndexExclusive === lines.length
      : span.endIndexExclusive + metadata.followingContextLineCount <=
          lines.length &&
        hashText(
          lines
            .slice(
              span.endIndexExclusive,
              span.endIndexExclusive + metadata.followingContextLineCount,
            )
            .join(""),
        ) === metadata.followingContextHash;
  return precedingContextMatches && followingContextMatches;
}

function getLineRangeContent(
  lines: readonly string[],
  span: SourceLineSpan,
): string {
  return lines.slice(span.startIndex, span.endIndexExclusive).join("");
}

function formatLineRangeVersion(
  content: string,
  lines: readonly string[],
  span: SourceLineSpan,
): string {
  const precedingContextStartIndex = Math.max(
    0,
    span.startIndex - RANGE_CONTEXT_LINE_COUNT,
  );
  const followingContextEndIndexExclusive = Math.min(
    lines.length,
    span.endIndexExclusive + RANGE_CONTEXT_LINE_COUNT,
  );
  const metadata: LineRangeVersionMetadata = {
    selectedLineCount: span.endIndexExclusive - span.startIndex,
    firstSelectedLineHash: hashText(lines[span.startIndex]),
    lastSelectedLineHash: hashText(lines[span.endIndexExclusive - 1]),
    precedingContextLineCount: span.startIndex - precedingContextStartIndex,
    precedingContextHash: hashText(
      lines.slice(precedingContextStartIndex, span.startIndex).join(""),
    ),
    followingContextLineCount:
      followingContextEndIndexExclusive - span.endIndexExclusive,
    followingContextHash: hashText(
      lines
        .slice(span.endIndexExclusive, followingContextEndIndexExclusive)
        .join(""),
    ),
  };
  const encoded = Buffer.from(JSON.stringify(metadata), "utf8").toString(
    "base64url",
  );
  return `${LINE_RANGE_VERSION_PREFIX}${hashText(content)}:${encoded}`;
}

function parseLineRangeVersion(
  value: string | undefined,
): ParsedLineRangeVersion | null {
  if (!value?.startsWith(LINE_RANGE_VERSION_PREFIX)) {
    return null;
  }
  const versionBody = value.slice(LINE_RANGE_VERSION_PREFIX.length);
  const metadataSeparatorIndex = versionBody.indexOf(":");
  if (metadataSeparatorIndex === -1) {
    return null;
  }
  const contentHash = versionBody.slice(0, metadataSeparatorIndex);
  if (!isSha256Hash(contentHash)) {
    return null;
  }
  try {
    const decodedMetadata: unknown = JSON.parse(
      Buffer.from(
        versionBody.slice(metadataSeparatorIndex + 1),
        "base64url",
      ).toString("utf8"),
    );
    if (!isLineRangeVersionMetadata(decodedMetadata)) {
      return null;
    }
    return { contentHash, metadata: decodedMetadata };
  } catch {
    return null;
  }
}

function isLineRangeVersionMetadata(
  value: unknown,
): value is LineRangeVersionMetadata {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === LINE_RANGE_VERSION_METADATA_FIELD_COUNT &&
    isSafeIntegerInRange(
      record.selectedLineCount,
      1,
      Number.MAX_SAFE_INTEGER,
    ) &&
    isSafeIntegerInRange(
      record.precedingContextLineCount,
      0,
      RANGE_CONTEXT_LINE_COUNT,
    ) &&
    isSafeIntegerInRange(
      record.followingContextLineCount,
      0,
      RANGE_CONTEXT_LINE_COUNT,
    ) &&
    isSha256Hash(record.firstSelectedLineHash) &&
    isSha256Hash(record.lastSelectedLineHash) &&
    isSha256Hash(record.precedingContextHash) &&
    isSha256Hash(record.followingContextHash)
  );
}

function parseLineRange(
  fragment: string,
  resource: string,
): RepositoryLineRange {
  const match = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/u.exec(fragment);
  if (!match) {
    throw new EvidenceResourceError(
      `Evidence fragment must be a line range such as #L10-L24: ${resource}`,
    );
  }
  const startLine = Number(match[1]);
  const endLine = Number(match[2] ?? match[1]);
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)) {
    throw new EvidenceResourceError(
      `Evidence line range exceeds the supported integer range: ${resource}`,
    );
  }
  if (endLine < startLine) {
    throw new EvidenceResourceError(
      `Evidence line range must end at or after its start: ${resource}`,
    );
  }
  return { startLine, endLine };
}

function formatLineRange(range: RepositoryLineRange): string {
  const { startLine, endLine } = range;
  if (
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine
  ) {
    throw new EvidenceResourceError(
      "Repository evidence line range is invalid.",
    );
  }
  return `L${startLine}-L${endLine}`;
}

function areLineRangesEqual(
  left: RepositoryLineRange | undefined,
  right: RepositoryLineRange | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.startLine === right.startLine &&
      left.endLine === right.endLine)
  );
}

function containsControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint <= 0x1f || codePoint === 0x7f);
  });
}

function isSafeIntegerInRange(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= maximum
  );
}

function isPathInside(rootDir: string, candidate: string): boolean {
  const relative = path.relative(rootDir, candidate);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function createHashedVersion(algorithm: string, content: string): string {
  return `${algorithm}:sha256:${hashText(content)}`;
}

function hashText(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function isSha256Hash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ((error as { code?: unknown }).code === "ENOENT" ||
      (error as { code?: unknown }).code === "ENOTDIR")
  );
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
