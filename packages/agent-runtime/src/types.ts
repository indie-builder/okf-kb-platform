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
    existingTemplatePaths?: R<S>;
  };

export type ScenarioSynthesisMode =
  "claude-agent-sdk" | "deterministic-fallback";
export type ScenarioDependencyKind =
  "rule" | "api" | "event" | "config" | "data" | "implementation" | "exception";
export type ScenarioStepRefKind = "page" | "scenario" | "shared_capability";
export type ScenarioStepDirection =
  | "calls"
  | "publishes"
  | "consumes"
  | "reads"
  | "writes"
  | "compensates"
  | "gated_by";
export type ScenarioControlKind =
  "feature_flag" | "gray_release" | "env" | "config" | "compat";
export type ScenarioChainKind =
  "sync" | "async" | "branch" | "compensation" | "fallback";

export type ScenarioSynthesisStep = {
  action: S;
  page: S;
  when?: S;
  symbol?: S;
  kind?: ScenarioDependencyKind;
  refKind?: ScenarioStepRefKind;
  refKbId?: S;
  direction?: ScenarioStepDirection;
  chainId?: S;
};

export type ScenarioSynthesisBranch = {
  condition: S;
  targetChainId: S;
  rationale?: S;
};

export type ScenarioSynthesisChain = {
  id: S;
  name: S;
  entry: S;
  kind: ScenarioChainKind;
  condition?: S;
  controlIds?: SA;
  steps: ScenarioSynthesisStep[];
  branches?: ScenarioSynthesisBranch[];
};

export type ScenarioSynthesisControl = {
  id: S;
  kind: ScenarioControlKind;
  key: S;
  environments: SA;
  condition: S;
  resource?: S;
  defaultValue?: S;
};

export type ScenarioSynthesisClaimBinding = {
  id: S;
  statement: S;
  chainId?: S;
  controlIds?: SA;
  resource: S;
  revision?: S;
  version?: S;
  environment?: S;
};

export type ScenarioSynthesisSharedRef = {
  id: S;
  kind: "scenario" | "shared_capability";
  kbId?: S;
  page: S;
  version?: S;
  role: S;
  chainId?: S;
};

export type ScenarioSynthesisRepoBaseline = {
  repository: S;
  sourceId?: S;
  branch?: S;
  commitSha: S;
  environment?: S;
  configUnit?: S;
};

export type ScenarioCallChainHint = {
  from: S;
  to: S;
  symbol: S;
  kind: S;
  resource?: S;
  line?: N;
};

export type ScenarioReverseCallerHint = {
  caller: S;
  target: S;
  resource?: S;
  line?: N;
};

export type ScenarioMqConsumerHint = {
  topic: S;
  role: "publisher" | "consumer";
  handler: S;
  resource?: S;
  line?: N;
};

export type ScenarioRegistrationHint = {
  kind: "route" | "callback" | "cron" | "webhook";
  target: S;
  resource?: S;
  line?: N;
};

export type ScenarioCompensationHint = {
  kind: "retry" | "compensate" | "reconcile" | "fallback";
  symbol: S;
  resource?: S;
  line?: N;
};

export type ScenarioEscalationCandidate = {
  kind: S;
  question: S;
  evidenceRef?: S;
  blocking: B;
};

export type ScenarioDiscoveryCandidate = {
  page: S;
  title: S;
  version?: S;
  excerpt?: S;
  line?: N;
  resource?: S;
  sourceId?: S;
  revision?: S;
  sourceVersion?: S;
  symbols?: SA;
  kind: ScenarioDependencyKind;
  match?: "selected" | "query" | "identifier" | "linked" | S;
  status?: S;
};

export type ScenarioStaticDiscovery = {
  candidates: ScenarioDiscoveryCandidate[];
  relations?: Array<{ from: S; to: S; via: S }>;
  unresolved?: SA;
  uncompiled?: SA;
  callChains?: ScenarioCallChainHint[];
  reverseCallers?: ScenarioReverseCallerHint[];
  mqConsumers?: ScenarioMqConsumerHint[];
  registrations?: ScenarioRegistrationHint[];
  compensations?: ScenarioCompensationHint[];
  detectedControls?: ScenarioSynthesisControl[];
  sharedDependencies?: ScenarioSynthesisSharedRef[];
  repoBaselines?: ScenarioSynthesisRepoBaseline[];
  escalationCandidates?: ScenarioEscalationCandidate[];
};

export type SearchRepoSymbolInput = {
  symbol: S;
  sourceId?: S;
  pathPrefix?: S;
  limit?: N;
};

export type SearchRepoSymbolHit = {
  sourceId: S;
  path: S;
  line: N;
  snippet: S;
};

export type SearchRepoSymbolResult = {
  symbol: S;
  matches: SearchRepoSymbolHit[];
  truncated: B;
};

export type ScenarioInvestigatorPorts = {
  listSources(): Promise<SourceDescriptor[]>;
  readSource(sourceId: S, range?: SourceReadRange): Promise<S>;
  listRepoFiles?: (i?: ListRepoFilesInput) => Promise<ListRepoFilesResult>;
  readRepoFile?: (i: ReadRepoFileInput) => Promise<ReadRepoFileResult>;
  searchRepoSymbol?: (
    i: SearchRepoSymbolInput,
  ) => Promise<SearchRepoSymbolResult>;
  listPages(kbId?: S): Promise<SA>;
  readPage(p: S, kbId?: S): Promise<S | null>;
};

export type ScenarioSynthesisSubmission = {
  title?: S;
  body: S;
  aliases?: SA;
  steps?: ScenarioSynthesisStep[];
  chains?: ScenarioSynthesisChain[];
  controls?: ScenarioSynthesisControl[];
  claimBindings?: ScenarioSynthesisClaimBinding[];
  sharedDependencies?: ScenarioSynthesisSharedRef[];
  questions?: SA;
  escalationCandidates?: ScenarioEscalationCandidate[];
};

export type ScenarioInvestigatorMcpServerHooks = {
  onSynthesisSubmitted?: (submission: ScenarioSynthesisSubmission) => void;
};

export type ExistingScenarioContext = {
  title?: S;
  body?: S;
  steps?: ScenarioSynthesisStep[];
  chains?: ScenarioSynthesisChain[];
  controls?: ScenarioSynthesisControl[];
  claimBindings?: ScenarioSynthesisClaimBinding[];
  sharedDependencies?: ScenarioSynthesisSharedRef[];
  questions?: SA;
};

export type SynthesizeScenarioOptions = P<
  | "title"
  | "domainPath"
  | "domainTitle"
  | "domainBody"
  | "owner"
  | "environment"
  | "language"
  | "model"
  | "anthropicApiKey"
  | "cwd"
> & {
  query: S;
  aliases?: SA;
  symbols?: SA;
  discovery: ScenarioStaticDiscovery;
  existingScenario?: ExistingScenarioContext;
  ports?: ScenarioInvestigatorPorts;
  mode?: "auto" | "llm" | "claude-agent-sdk" | "fallback";
  maxTurns?: N;
  abortController?: AbortController;
};

export type SynthesizeScenarioResult = {
  synthesisMode: ScenarioSynthesisMode;
  title: S;
  body: S;
  aliases: SA;
  steps: ScenarioSynthesisStep[];
  chains: ScenarioSynthesisChain[];
  controls: ScenarioSynthesisControl[];
  claimBindings: ScenarioSynthesisClaimBinding[];
  sharedDependencies: ScenarioSynthesisSharedRef[];
  repoBaselines: ScenarioSynthesisRepoBaseline[];
  questions: SA;
  escalationCandidates: ScenarioEscalationCandidate[];
  latencyMs: N;
  inputTokens?: N;
  outputTokens?: N;
};

export type BenchmarkArm = "no-kb" | "rag" | "scenario-kb";
export type FirstDivergenceKind =
  "missing_knowledge" | "routing_error" | "verification_gap" | "coding_error";
export type BenchmarkExecutionMode = "auto" | "llm" | "deterministic-sim";
export type BenchmarkResolvedExecutionMode =
  "claude-agent-sdk" | "deterministic-sim";
export type BenchmarkStage =
  "understand" | "route" | "retrieve" | "verify" | "plan" | "code" | "test";

export type BenchmarkTaskSpec = {
  id: S;
  title: S;
  query: S;
  prompt?: S;
  scenario?: S;
  chain?: S;
  repository?: S;
  activeFiles?: SA;
  environment?: S;
  expectedDomains?: SA;
  expectedScenarios?: SA;
  expectedRepos?: SA;
  expectedChains?: SA;
  requiredFacts?: SA;
  requiredPages?: SA;
  requiredControls?: SA;
  requiredEvidenceResources?: SA;
  compatibilityConstraints?: SA;
  checkCommand?: S;
  tags?: SA;
};

export type BenchmarkTraceEvent = {
  stepIndex: N;
  stage: BenchmarkStage;
  ok: B;
  summary: S;
  expected?: S;
  actual?: S;
  tokens?: N;
};

export type BenchmarkDimensions = {
  functional: N;
  implementation: N;
  compatibilitySafety: N;
  engineeringQuality: N;
  overall: N;
};

export type BenchmarkFirstDivergence = {
  stepIndex: N;
  stage: BenchmarkStage;
  rootCause: FirstDivergenceKind;
  explanation: S;
};

export type BenchmarkArmResult = {
  arm: BenchmarkArm;
  passed: B;
  dimensions: BenchmarkDimensions;
  tokens: N;
  latencyMs: N;
  trace: BenchmarkTraceEvent[];
  firstDivergence?: BenchmarkFirstDivergence;
};

export type BenchmarkRetrievalPayload = {
  content: S;
  tokens: N;
  truncated?: B;
  matchedDomains?: SA;
  matchedScenarios?: SA;
  matchedRepos?: SA;
  matchedChains?: SA;
  matchedPages?: SA;
  matchedControls?: SA;
  evidenceResources?: SA;
  sharedDependencies?: SA;
  latencyMs?: N;
  metadata?: Record<S, unknown>;
};

export type BenchmarkCatalogFacts = {
  availableDomains: SA;
  availableScenarios: SA;
  availableRepos: SA;
  availableChains: SA;
  availablePages: SA;
  availableControls?: SA;
  availableEvidenceResources?: SA;
  catalogText: S;
  factsInCatalog?: Record<S, B>;
};

export type BenchmarkCheckCommandInput = {
  task: BenchmarkTaskSpec;
  arm: BenchmarkArm;
  command?: S;
  retrieved: BenchmarkRetrievalPayload;
  planSummary: S;
  solutionSummary?: S;
};

export type BenchmarkCheckCommandResult = {
  ok: B;
  summary: S;
  exitCode?: N;
  output?: S;
};

export type BenchmarkSupplyPorts = {
  retrieveNoKb(task: BenchmarkTaskSpec): Promise<BenchmarkRetrievalPayload>;
  retrieveRag(task: BenchmarkTaskSpec): Promise<BenchmarkRetrievalPayload>;
  retrieveScenarioKb(
    task: BenchmarkTaskSpec,
  ): Promise<BenchmarkRetrievalPayload>;
  inspectCatalog(task: BenchmarkTaskSpec): Promise<BenchmarkCatalogFacts>;
  readRepoFile(i: ReadRepoFileInput): Promise<ReadRepoFileResult>;
  runCheckCommand?: (
    i: BenchmarkCheckCommandInput,
  ) => Promise<BenchmarkCheckCommandResult>;
};

export type BenchmarkSolutionSubmission = {
  plan: S;
  solutionSummary: S;
  verifiedFacts?: SA;
  verifiedControls?: SA;
  verifiedResources?: SA;
  compatibilityNotes?: S;
};

export type BenchmarkAgentMcpServerHooks = {
  onSolutionSubmitted?: (submission: BenchmarkSolutionSubmission) => void;
  onCheckRun?: (result: BenchmarkCheckCommandResult) => void;
};

export type BenchmarkTaskOutcome = {
  taskId: S;
  title: S;
  query: S;
  task: BenchmarkTaskSpec;
  reusedFromParent?: B;
  arms: BenchmarkArmResult[];
};

export type BenchmarkArmSummary = {
  arm: BenchmarkArm;
  totalTasks: N;
  passedTasks: N;
  passRate: N;
  avgDimensions: BenchmarkDimensions;
  totalTokens: N;
  avgLatencyMs: N;
  divergenceCounts: Record<FirstDivergenceKind, N>;
};

export type RunBenchmarkSuiteOptions = P<
  "model" | "anthropicApiKey" | "cwd"
> & {
  datasetVersion: S;
  sutVersion: S;
  evaluatorVersion: S;
  arms: readonly BenchmarkArm[];
  tasks: readonly BenchmarkTaskSpec[];
  ports: BenchmarkSupplyPorts;
  executionMode?: BenchmarkExecutionMode;
  maxTokens?: N;
  passThreshold?: N;
  maxTurns?: N;
  abortController?: AbortController;
};

export type RunBenchmarkSuiteResult = {
  executionMode: BenchmarkResolvedExecutionMode;
  datasetVersion: S;
  sutVersion: S;
  evaluatorVersion: S;
  arms: BenchmarkArm[];
  summary: {
    totalTasks: N;
    byArm: BenchmarkArmSummary[];
    scenarioVsNoKbDelta?: N;
    scenarioVsRagDelta?: N;
  };
  tasks: BenchmarkTaskOutcome[];
  latencyMs: N;
};
