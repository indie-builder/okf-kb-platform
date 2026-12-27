# OKF-KB Platform Product Context

## Product Essence

OKF-KB is a multi-tenant enterprise Knowledge Base and Wiki platform built on **OKF v0.3** (Open Knowledge Format), **Grounded Claims**, **Git-backed revision history**, pure OKF H2 section BM25/trigram retrieval, and **`@anthropic-ai/claude-agent-sdk`** autonomous agents. Teams ingest documents, codebases, web URLs, and workspace connectors, compile them into verifiable OKF v0.3 wiki pages with versioned evidence links, inspect knowledge topology in an interactive graph, search exact H2 sections, and connect IDEs or coding agents over Remote Streamable HTTP MCP and the `okfkb` CLI.

## Target Users & Real Usage Scene

- **Platform & Backend Engineers**: Maintain architecture wikis, service runbooks, API specs, and codebase references with real Git diffs, rollback safety, and `repo://` claim drift checks.
- **Technical Operations & Knowledge Maintainers**: Upload PDF/DOCX/XLSX/PPTX documentation via Python `docreader`, monitor async compile jobs, resolve stale or unresolved grounding claims, and audit workspace governance events.
- **AI Coding Agents & IDE Power Users**: Query section-level pure OKF search (BM25 + Chinese trigram + source-path boosting), stream grounded Q&A with transparent `kb_search`/`kb_read` tool traces, and operate both Remote MCP (`/mcp`) and browser WebMCP (`@ui-sdk/react/agent`).

Users operate in high-ambient-light office and engineering workstations across desktop monitors (`1280px+`) and laptop viewports (`1024px-1440px`), with responsive drawer navigation down to tablet and mobile widths.

## Core Surface Modes & Information Architecture

OKF-KB unifies enterprise knowledge operations and direct reading under a signature **「B 端知识治理 + 一键沉浸文档阅读」(Operate + Read Dual-Surface)** architecture pairing a **Three-State Contextual Drill-Down Sidebar (`Primary ⇄ KB Secondary / Governance Secondary`)** with a **Project-Wide Unified Linear Content Architecture (`PageShell` — fixed `52px` `PageHeader` + `44px` `PageToolbar`, zero nested horizontal tabs)**:

- **State A — Primary Project Sidebar（Project = Workspace）**: Persistent flush dark-carbon (`#0F0F10`) collapsible sidebar (`240px` ⇄ `64px` icon rail) with dark-themed `DropdownMenu` Project Switcher (with `+ 新建项目` tucked cleanly inside), live `/health/ready` `ConnectionPopover` status footer (linking to `系统与监控` for admins), and RBAC-pruned grouped navigation (**工作台** & **项目与系统**):
  1. `知识库体系` (`/projects/:wsId/kbs`, default landing view — crisp card grid defaulting to `卡片` with `卡片 | 列表` toggle, `向此库提问` / `资料接入` / `更新与质量` / `开放接入` actions, inline telemetry, and zero security logs mixed below asset cards)
  2. `跨库智能问答` (`/projects/:wsId/chat`, Master-Detail multi-KB Claude Agent SDK streaming chat with `252px` KB scope & sessions rail + clickable citations)
  3. `项目治理` (`/projects/:wsId/governance/members`, `admin`/`owner` only — drills smoothly into State C Governance Secondary Sidebar)
  4. `系统与监控` (`/projects/:wsId/system`, `admin`/`owner` only — Linear Settings horizontal rows for `/health/ready` subsystem probes, `/docs` & `/openapi.json` links, and single-source-of-truth console connection config)
- **State B — Knowledge Base Secondary Sidebar (`/projects/:wsId/kbs/:kbId/:kbView`)**: Entering any KB switches the left `#0F0F10` sidebar to a dedicated KB drill-down menu (`← 返回知识库体系` + KB identity card + `ConnectionPopover` footer) organizing 6 user-story-oriented single-KB views into 3 groups with zero nested horizontal tabs, RBAC sidebar pruning (`viewer`: 2 State A + 3 State B items; `editor`: 2 State A + 6 State B items; `admin`/`owner`: 4 State A + 6 State B items), and lossless `replaceState` legacy route redirects (`/graph` → `/wiki?mode=graph`, `/search` → `/wiki?mode=search` preserving `?q=`, `/sync` → `/sources?focus=sync`, `/jobs` → `/quality` preserving `?feedbackId=`):
  - **使用知识**: `知识文档` (`/wiki`, unified `文档 | 检索 | 图谱` `SegmentedControl` inside the `52px` `PageHeader` — 3-pane editorial docs reader, live split H2 section search with tree-search handoff, and light `#F8FAFC` architectural dot-grid knowledge graph), `智能问答` (`/ask`, native in-KB locked-scope Claude Agent SDK streaming Q&A with quiet `跨库问答 ↗` handoff and feedback-to-quality routing)
  - **生产与保鲜**: `资料接入` (`/sources`, unified local upload + compact embedded auto-sync channel strip + 2-step Guided Connect Wizard + conditional pending-compile handoff banner & Source Chunk Preview Drawer), `更新与质量` (`/quality`, 4-cell telemetry bar, collapsible 4-stage compile pipeline, Q&A Feedback Governance Queue `KbFeedbackQueue`, and per-document grounding drift & verification health table; sidebar badge surfaces active compile spinner or combined drift + open feedback count)
  - **接入与配置**: `开放接入` (`/integrations`, KB-scoped `/mcp?kbId=` & `X-OKF-KB-Id` Remote MCP configs with live endpoint test, pre-filled `--kb` CLI commands & REST cURL examples), `知识库设置` (`/settings`, Linear Settings rows with dirty-state save, KB ID copy & red-tinted danger zone)
- **State C — Governance Secondary Sidebar (`/projects/:wsId/governance/:govView`)**: Entering Project Governance switches the left sidebar to `← 返回工作台` + 3 pure governance views across 2 groups: **访问控制** (`成员与权限 (RBAC)` `/members`, `API 密钥` `/api-keys`) and **安全合规** (`审计日志` `/audit`).

1. **Operate Mode** (Project Sidebar, KB Overview Grid, Sources & Compile Jobs, Cross-KB Agent Q&A, Single-KB Search Lab, Knowledge Graph, Governance & System Monitor): Task completion, scannability, dense operational tables, transparent subsystem health (`/health/ready`), and predictable keyboard-first controls lead.
2. **Read Mode & Immersive Focus Mode** (3-Column Editorial OKF Docs Portal, Provenance Drawer, Graph Node Reader): Calm, high-contrast reading column (`74ch` max measure, `15px` prose, `1.72` line-height) framed by an independently collapsible Left OKF Directory Tree (`268px`) and Right On-This-Page Outline Rail (`248px`, extracted H2/H3 TOC + Claims summary + Related/Backlink pages). One-click **「沉浸阅读」** hides the outer B-end sidebar and KB detail header chrome, turning any KB into a pure distraction-free documentation portal.

## Core Capabilities & Durable Invariants

- **OKF v0.3 Authoring & Git History**: Every page edit validates/repairs OKF frontmatter, commits to per-KB Git storage, and supports unified diffs and one-click rollback.
- **Grounded Claims Verification**: Claims track versioned evidence (`repo://path#Lx-Ly`, `doc://sourceId#page-N`, `web://url`) and surface `stale` or `unresolved` drift clearly in both Wiki and Sources & Jobs views.
- **Interactive Knowledge Graph**: Zero-CDN Canvas 2D force-directed physics graph with auto-sleep convergence (0% idle CPU on 500-1,000+ node graphs), hover neighbor highlighting, and side-by-side Markdown inspection.
- **OKF Section Retrieval & Streaming Agent Q&A**: Ranked H2 section hits (`bm25` with CJK trigram & path-hint boosting, plus `exact` phrase matching) paired with provenance inspection and AI SDK streaming answers showing live tool calls, agent mode (`Claude Agent SDK` or `Extractive Fallback`), and clickable citations.
- **Enterprise Governance & Observability**: Multi-tenant workspaces, RBAC roles (`owner`, `admin`, `editor`, `viewer`), one-time secret API keys, paginated Audit Logs with `requestId` and W3C `traceId`, live `/health/ready` probes, and `/docs` OpenAPI Explorer access.
- **Agent-Ready Interface**: Built on `@ui-sdk/react/*` headless behaviors wrapped in shadcn/ui components with accessible control names, `data-agent-secret` masking, `data-agent-confirm` protection on destructive actions, and WebMCP registration (`@ui-sdk/react/agent`).
