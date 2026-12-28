type S = string;
type N = number;
type B = boolean;
type SA = S[];
type R<K extends S, V = S> = Record<K, V>;
type P<K extends S, V = S> = Partial<R<K, V>>;
type CB<V> = (v: V) => void | Promise<void>;
type Mode = "docs" | "code" | "hybrid";
type Key = R<"kbId" | "pagePath">;
type Ref = Key & { title: S; kbMode?: Mode; sources?: SA } & P<"kbName">;
type Sec = P<"sectionAnchor" | "sectionHeading">;
type Trust = { trustStatus?: CitationTrustStatus } & P<
  "verifiedAt" | "generatedAt"
>;
type Lines = P<"startLine" | "endLine", N>;
type Tel = P<"latencyMs" | "ttftMs" | "inputTokens" | "outputTokens", N> & {
  aborted?: B;
};
type Sdk = P<"model" | "anthropicApiKey" | "cwd"> & {
  mode?: "auto" | "claude-agent-sdk" | "fallback";
  abortController?: AbortController;
};
type Loc = R<"sourceId" | "path">;
type PT = R<"path" | "title">;
export type EffectiveQaProfile = "code" | "docs" | "cross-kb";
export type CitationTrustStatus =
  "verified" | "generated" | "stale" | "unresolved";
export type KbSummary = R<"id" | "name"> &
  P<"workspaceId" | "slug" | "description"> & { mode?: Mode; pageCount?: N };
export type SearchMode = "graph" | "bm25" | "exact";
export type OkfTrustTier =
  "unverified" | "machine-confirmed" | "human-reviewed";
export type EpistemicEdgeType =
  | "supersedes"
  | "contradicts"
  | "corroborates"
  | "extends"
  | "complements"
  | "links_to";
export type SearchViaEdge = {
  from: S;
  type: EpistemicEdgeType;
  direction: "outbound" | "inbound";
};
export type SearchEpistemicAlert = {
  type: "supersedes" | "contradicts";
  source: S;
  related: S;
  relatedTitle?: S;
  relatedStatus?: S;
  direction?: "outbound" | "inbound";
};
export type SearchInput = {
  query: S;
  kbId?: S;
  limit?: N;
  mode?: SearchMode;
  expandHops?: N;
  includeRaw?: B;
} & P<"kbIds" | "paths", SA>;
export type SearchHit = Ref &
  Sec & {
    excerpt: S;
    score: N;
    tags?: SA;
    aliases?: SA;
    status?: S;
    supersededBy?: S;
    trustTier?: OkfTrustTier;
    isStale?: B;
    bm25Score?: N;
    graphBoost?: N;
    graphExpanded?: B;
    viaEdges?: SearchViaEdge[];
    epistemicAlerts?: SearchEpistemicAlert[];
    untrusted?: B;
  };
export type ReadSectionInput = Key & { sections?: SA };
export type ReadSectionChunk = R<"anchor" | "heading" | "content">;
export type ReadSectionResult = Ref &
  Trust & { content: S; sections?: ReadSectionChunk[] } & P<
    "type" | "description"
  > &
  P<"tags" | "verified" | "availableAnchors", SA> &
  P<"driftIssueCount" | "unresolvedIssueCount", N>;
export type KbSearchPort = {
  search(i: SearchInput): Promise<SearchHit[]>;
  read(i: ReadSectionInput): Promise<ReadSectionResult>;
  listKbs(): Promise<KbSummary[]>;
  listPages(kbId: S): Promise<SA>;
};
export type SourceDescriptor = R<"id" | "title"> &
  P<"path" | "uri" | "mimeType" | "summary"> &
  P<"charCount" | "pageCount", N> & {
    kind: "upload" | "git" | "url" | "feishu" | "notion" | S;
    tags?: SA;
  };
export type SourceReadRange = Lines & P<"startChar" | "endChar" | "page", N>;
export type ClaimEvidenceRef = { resource: S; excerpt?: S };
export type ClaimSummary = R<"id" | "statement"> & {
  pagePath?: S;
  status?: "verified" | "stale" | "unresolved" | "draft" | S;
  evidence: ClaimEvidenceRef[];
};
export type PlannedPage = PT & { type?: S; purpose: S } & P<
    "seedSourceIds" | "relatedPages" | "instructions",
    SA
  >;
export type WikiPlan = { summary?: S; pages: PlannedPage[] };
export type ProposedClaim = {
  id?: S;
  statement: S;
  evidence: ClaimEvidenceRef[];
};
export type SubmitPageInput = {
  path: S;
  summary?: S;
  claims?: ProposedClaim[];
} & P<"confirmedClaimIds" | "retractedClaimIds", SA>;
export type RepoFileEntry = Loc & { bytes?: N };
type RFE = RepoFileEntry;
export type ListRepoFilesInput = P<"sourceId" | "dir" | "pattern"> & {
  limit?: N;
};
export type ListRepoFilesResult = { files: RFE[]; total: N; truncated: B };
export type ReadRepoFileInput = Lines & { sourceId?: S; path: S };
export type ReadRepoFileResult = Loc &
  Required<Lines> & { content: S; totalLines: N };
type LintW = Array<R<"code" | "message">>;
export type WikiCompilerPorts = {
  listSources(): Promise<SourceDescriptor[]>;
  readSource(sourceId: S, range?: SourceReadRange): Promise<S>;
  listRepoFiles?: (i?: ListRepoFilesInput) => Promise<ListRepoFilesResult>;
  readRepoFile?: (i: ReadRepoFileInput) => Promise<ReadRepoFileResult>;
  listExistingPages(): Promise<SA>;
  readPage(p: S): Promise<S | null>;
  writePage(p: S, md: S): Promise<void>;
  lintPage?: (p: S, md: S) => Promise<LintW> | LintW;
  submitPlan(plan: WikiPlan): Promise<{ accepted: N }>;
  submitPage(i: SubmitPageInput): Promise<{ completed: B; remaining: N }>;
  inspectClaims(pagePath: S): Promise<ClaimSummary[]>;
};
export type KbAgentPorts = {
  search: KbSearchPort;
  compiler?: WikiCompilerPorts;
};
export type KbCitation = Ref & Sec & Trust & { index?: N; excerpt?: S };
export type KbQaToolHitSummary = R<"kbId" | "page" | "title"> &
  P<"kbName" | "section"> & { score: N };
type HitS = KbQaToolHitSummary;
export type KbQaToolOutput = { summary: S; topHits?: HitS[] } & P<
  "count" | "durationMs",
  N
>;
type Out = KbQaToolOutput;
export type KbQaMode = "claude-agent-sdk" | "extractive-fallback";
type QaBase = { answer: S; citations: KbCitation[]; mode: KbQaMode };
export type KbQaStreamEvent =
  | { type: "tool_call"; tool: S; input: unknown }
  | { type: "tool_result"; tool: S; summary: S; output?: Out }
  | { type: "delta"; text: S }
  | { type: "citations"; citations: KbCitation[] }
  | ({ type: "done" } & QaBase & Tel);
export type KbQaMessage = { role: "user" | "assistant"; content: S };
export type KbQaAgentOptions = Sdk & {
  question: S;
  ports: KbSearchPort;
  history?: KbQaMessage[];
  profile?: EffectiveQaProfile;
} & P<"kbId" | "customInstructions" | "answerTemplate" | "systemPrompt"> &
  P<"kbIds" | "pathHints", SA> &
  P<"strictCitation" | "verifiedOnly" | "includeMermaid" | "compareMode", B> &
  P<"maxTurns" | "maxSearchResults", N>;
export type KbQaToolCallRecord = {
  tool: S;
  input: unknown;
  summary?: S;
  output?: Out;
};
export type KbQaResult = Tel & QaBase & { toolCalls: KbQaToolCallRecord[] };
export type WikiCompilerMode = "claude-agent-sdk" | "template-fallback";
type WCM = WikiCompilerMode;
export type WikiCompilePhase =
  "planning" | "generating" | "finalizing" | "complete" | "failed";
export type WikiCompileProgress = {
  phase: WikiCompilePhase;
  message: S;
  mode: WCM;
  currentPage?: S;
} & P<"totalPages" | "completedPages", N>;
export type CompileKnowledgeBaseOptions = Sdk & {
  kbName: S;
  kbMode?: Mode;
  ports: WikiCompilerPorts;
  initialPlan?: WikiPlan;
  completedPagePaths?: readonly S[];
  onProgress?: CB<WikiCompileProgress>;
  onPlanCreated?: CB<WikiPlan>;
  onPageCompleted?: CB<CompiledPageOutcome>;
} & P<"kbDescription" | "language" | "instructions"> &
  P<
    | "concurrency"
    | "plannerMaxTurns"
    | "workerMaxTurns"
    | "maxPages"
    | "maxRetries"
    | "baseRetryDelayMs",
    N
  >;
export type CompiledPageOutcome = PT & {
  status: "completed" | "failed";
  claimsSubmitted: N;
  error?: S;
};
type CPO = CompiledPageOutcome;
export type CompileKnowledgeBaseResult = {
  mode: WCM;
  plan: WikiPlan;
  pages: CPO[];
} & R<"completedCount" | "failedCount", N>;
export type KbQueryMcpServerHooks = {
  onSearchHits?: (h: SearchHit[]) => void;
  onReadResult?: (r: ReadSectionResult) => void;
};
export type WikiPlannerMcpServerHooks = {
  onPlanSubmitted?: (p: WikiPlan, r: { accepted: N }) => void;
};
export type WikiPageWorkerMcpServerHooks = {
  onPageWritten?: (p: S, md: S) => void;
  onPageSubmitted?: (
    i: SubmitPageInput,
    r: { completed: B; remaining: N },
  ) => void;
};
export type QueryRewriteResult = R<"original" | "rewritten"> & {
  wasRewritten: B;
  contextTerms: SA;
};
export type WikiCompilerRunOptions = CompileKnowledgeBaseOptions &
  P<
    | "targetSourceIds"
    | "changedSourceIds"
    | "driftPages"
    | "driftSummary"
    | "protectedVerifiedPages",
    SA
  > & {
    compileMode?: "full" | "incremental";
    force?: B;
    existingPageTitles?: R<S>;
  };
