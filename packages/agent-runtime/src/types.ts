export type EffectiveQaProfile = "code" | "docs" | "cross-kb";

export type CitationTrustStatus =
  "verified" | "generated" | "stale" | "unresolved";

export interface KbSummary {
  id: string;
  workspaceId?: string;
  name: string;
  slug?: string;
  description?: string;
  mode?: "docs" | "code" | "hybrid";
  pageCount?: number;
}

export interface SearchInput {
  query: string;
  kbId?: string;
  kbIds?: string[];
  paths?: string[];
  limit?: number;
}

export interface SearchHit {
  kbId: string;
  kbName?: string;
  kbMode?: "docs" | "code" | "hybrid";
  pagePath: string;
  title: string;
  sectionAnchor?: string;
  sectionHeading?: string;
  excerpt: string;
  score: number;
  tags?: string[];
  sources?: string[];
}

export interface ReadSectionInput {
  kbId: string;
  pagePath: string;
  sections?: string[];
}

export interface ReadSectionChunk {
  anchor: string;
  heading: string;
  content: string;
}

export interface ReadSectionResult {
  kbId: string;
  kbName?: string;
  kbMode?: "docs" | "code" | "hybrid";
  pagePath: string;
  title: string;
  type?: string;
  description?: string;
  tags?: string[];
  content: string;
  sections?: ReadSectionChunk[];
  sources?: string[];
  verified?: string[];
  trustStatus?: CitationTrustStatus;
  verifiedAt?: string;
  generatedAt?: string;
  driftIssueCount?: number;
  unresolvedIssueCount?: number;
  availableAnchors?: string[];
}

export interface KbSearchPort {
  search(input: SearchInput): Promise<SearchHit[]>;
  read(input: ReadSectionInput): Promise<ReadSectionResult>;
  listKbs(): Promise<KbSummary[]>;
  listPages(kbId: string): Promise<string[]>;
}

export interface SourceDescriptor {
  id: string;
  title: string;
  kind: "upload" | "git" | "url" | "feishu" | "notion" | string;
  path?: string;
  uri?: string;
  mimeType?: string;
  charCount?: number;
  pageCount?: number;
  summary?: string;
  tags?: string[];
}

export interface SourceReadRange {
  startLine?: number;
  endLine?: number;
  startChar?: number;
  endChar?: number;
  page?: number;
}

export interface ClaimEvidenceRef {
  resource: string;
  excerpt?: string;
}

export interface ClaimSummary {
  id: string;
  pagePath?: string;
  statement: string;
  status?: "verified" | "stale" | "unresolved" | "draft" | string;
  evidence: ClaimEvidenceRef[];
}

export interface PlannedPage {
  path: string;
  title: string;
  type?: string;
  purpose: string;
  seedSourceIds?: string[];
  relatedPages?: string[];
  instructions?: string[];
}

export interface WikiPlan {
  summary?: string;
  pages: PlannedPage[];
}

export interface ProposedClaim {
  id?: string;
  statement: string;
  evidence: ClaimEvidenceRef[];
}

export interface SubmitPageInput {
  path: string;
  summary?: string;
  confirmedClaimIds?: string[];
  claims?: ProposedClaim[];
  retractedClaimIds?: string[];
}

export interface RepoFileEntry {
  sourceId: string;
  path: string;
  bytes?: number;
}

export interface ListRepoFilesInput {
  sourceId?: string;
  dir?: string;
  pattern?: string;
  limit?: number;
}

export interface ListRepoFilesResult {
  files: RepoFileEntry[];
  total: number;
  truncated: boolean;
}

export interface ReadRepoFileInput {
  sourceId?: string;
  path: string;
  startLine?: number;
  endLine?: number;
}

export interface ReadRepoFileResult {
  sourceId: string;
  path: string;
  content: string;
  totalLines: number;
  startLine: number;
  endLine: number;
}

export interface WikiCompilerPorts {
  listSources(): Promise<SourceDescriptor[]>;
  readSource(sourceId: string, range?: SourceReadRange): Promise<string>;
  listRepoFiles?: (input?: ListRepoFilesInput) => Promise<ListRepoFilesResult>;
  readRepoFile?: (input: ReadRepoFileInput) => Promise<ReadRepoFileResult>;
  listExistingPages(): Promise<string[]>;
  readPage(path: string): Promise<string | null>;
  writePage(path: string, markdown: string): Promise<void>;
  lintPage?: (
    path: string,
    markdown: string,
  ) =>
    | Promise<Array<{ code: string; message: string }>>
    | Array<{ code: string; message: string }>;
  submitPlan(plan: WikiPlan): Promise<{ accepted: number }>;
  submitPage(
    input: SubmitPageInput,
  ): Promise<{ completed: boolean; remaining: number }>;
  inspectClaims(pagePath: string): Promise<ClaimSummary[]>;
}

export interface KbAgentPorts {
  search: KbSearchPort;
  compiler?: WikiCompilerPorts;
}

export interface KbCitation {
  index?: number;
  kbId: string;
  kbName?: string;
  kbMode?: "docs" | "code" | "hybrid";
  pagePath: string;
  title: string;
  sectionAnchor?: string;
  sectionHeading?: string;
  excerpt?: string;
  trustStatus?: CitationTrustStatus;
  verifiedAt?: string;
  generatedAt?: string;
  sources?: string[];
}

export interface KbQaToolHitSummary {
  kbId: string;
  kbName?: string;
  page: string;
  section?: string;
  title: string;
  score: number;
}

export interface KbQaToolOutput {
  summary: string;
  count?: number;
  durationMs?: number;
  topHits?: KbQaToolHitSummary[];
}

export type KbQaMode = "claude-agent-sdk" | "extractive-fallback";

export type KbQaStreamEvent =
  | { type: "tool_call"; tool: string; input: unknown }
  | {
      type: "tool_result";
      tool: string;
      summary: string;
      output?: KbQaToolOutput;
    }
  | { type: "delta"; text: string }
  | { type: "citations"; citations: KbCitation[] }
  | {
      type: "done";
      answer: string;
      citations: KbCitation[];
      mode: KbQaMode;
      latencyMs?: number;
      ttftMs?: number;
      inputTokens?: number;
      outputTokens?: number;
      aborted?: boolean;
    };

export interface KbQaMessage {
  role: "user" | "assistant";
  content: string;
}

export interface KbQaAgentOptions {
  question: string;
  ports: KbSearchPort;
  kbId?: string;
  kbIds?: string[];
  history?: KbQaMessage[];
  mode?: "auto" | "claude-agent-sdk" | "fallback";
  profile?: EffectiveQaProfile;
  strictCitation?: boolean;
  verifiedOnly?: boolean;
  includeMermaid?: boolean;
  pathHints?: string[];
  compareMode?: boolean;
  customInstructions?: string;
  answerTemplate?: string;
  model?: string;
  maxTurns?: number;
  maxSearchResults?: number;
  systemPrompt?: string;
  anthropicApiKey?: string;
  abortController?: AbortController;
  cwd?: string;
}

export interface KbQaToolCallRecord {
  tool: string;
  input: unknown;
  summary?: string;
  output?: KbQaToolOutput;
}

export interface KbQaResult {
  answer: string;
  citations: KbCitation[];
  mode: KbQaMode;
  toolCalls: KbQaToolCallRecord[];
  latencyMs?: number;
  ttftMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  aborted?: boolean;
}

export type WikiCompilerMode = "claude-agent-sdk" | "template-fallback";

export type WikiCompilePhase =
  "planning" | "generating" | "finalizing" | "complete" | "failed";

export interface WikiCompileProgress {
  phase: WikiCompilePhase;
  message: string;
  mode: WikiCompilerMode;
  totalPages?: number;
  completedPages?: number;
  currentPage?: string;
}

export interface CompileKnowledgeBaseOptions {
  kbName: string;
  kbDescription?: string;
  kbMode?: "docs" | "code" | "hybrid";
  language?: string;
  ports: WikiCompilerPorts;
  mode?: "auto" | "claude-agent-sdk" | "fallback";
  model?: string;
  concurrency?: number;
  plannerMaxTurns?: number;
  workerMaxTurns?: number;
  maxPages?: number;
  instructions?: string;
  anthropicApiKey?: string;
  abortController?: AbortController;
  cwd?: string;
  onProgress?: (progress: WikiCompileProgress) => void | Promise<void>;
  initialPlan?: WikiPlan;
  completedPagePaths?: readonly string[];
  onPlanCreated?: (plan: WikiPlan) => void | Promise<void>;
  onPageCompleted?: (outcome: CompiledPageOutcome) => void | Promise<void>;
  maxRetries?: number;
  baseRetryDelayMs?: number;
}

export interface CompiledPageOutcome {
  path: string;
  title: string;
  status: "completed" | "failed";
  claimsSubmitted: number;
  error?: string;
}

export interface CompileKnowledgeBaseResult {
  mode: WikiCompilerMode;
  plan: WikiPlan;
  pages: CompiledPageOutcome[];
  completedCount: number;
  failedCount: number;
}
