# OKF-KB Platform Product Context

## Product Essence

OKF-KB is a multi-tenant enterprise Knowledge Base and Wiki platform built on **OKF v0.3** (Open Knowledge Format), **Grounded Claims**, **Git-backed revision history**, hybrid retrieval, and **`@anthropic-ai/claude-agent-sdk`** autonomous agents. Teams ingest documents, codebases, web URLs, and workspace connectors, compile them into verifiable OKF v0.3 wiki pages with versioned evidence links, inspect knowledge topology in an interactive graph, search exact H2 sections, and connect IDEs or coding agents over Remote Streamable HTTP MCP and the `okfkb` CLI.

## Target Users & Real Usage Scene

- **Platform & Backend Engineers**: Maintain architecture wikis, service runbooks, API specs, and codebase references with real Git diffs, rollback safety, and `repo://` claim drift checks.
- **Technical Operations & Knowledge Maintainers**: Upload PDF/DOCX/XLSX/PPTX documentation via Python `docreader`, monitor async compile jobs, resolve stale or unresolved grounding claims, and audit workspace governance events.
- **AI Coding Agents & IDE Power Users**: Query section-level hybrid search (BM25 + Chinese trigram + vector RRF), stream grounded Q&A with transparent `kb_search`/`kb_read` tool traces, and operate both Remote MCP (`/mcp`) and browser WebMCP (`@ui-sdk/react/agent`).

Users operate in high-ambient-light office and engineering workstations across desktop monitors (`1280px+`) and laptop viewports (`1024px-1440px`), with responsive drawer navigation down to tablet and mobile widths.

## Core Surface Modes & Information Architecture

OKF-KB unifies enterprise knowledge operations and direct reading under a signature **「B 端知识治理 + 一键沉浸文档阅读」(Operate + Read Dual-Surface)** architecture modeled on a three-level Project-centric B-end Console:

- **Level 1 — 项目维度（Project = Workspace）**: Persistent dark-carbon (`#0F0F10`) project sidebar with Project Switcher, New Project modal, global `⌘K` cross-KB search trigger, live `/health/ready` status indicator, and 4 project-level spaces:
  1. `知识库体系` (`/projects/:wsId/kbs`, default landing view)
  2. `跨库智能问答` (`/projects/:wsId/chat`, multi-KB Claude Agent SDK streaming chat with KB scope checkboxes & clickable citations)
  3. `项目治理` (`/projects/:wsId/governance`, tabbed RBAC members, one-time API keys, MCP/CLI quickstart, and paginated Audit Logs)
  4. `系统与监控` (`/projects/:wsId/system`, `/health/ready` subsystem probe cards, `/docs` & `/openapi.json` links, connection config, and workspace list)
- **Level 2 — 知识库体系总览（`KnowledgeBaseListView`）**: Project KPI strip (`知识库总数`, `OKF 概念页总数`, `接入数据源数`, `Claims 漂移告警`), keyword + mode filters, and responsive KB cards displaying `N 篇可读文档 · OKF v0.3` status pills alongside two direct primary actions (**「阅读文档」** -> `?tab=wiki` and **「管理资料」** -> `?tab=sources`) plus smart-default card click (`pageCount > 0` opens docs directly; empty KBs open ingestion).
- **Level 3 — 单知识库工作台（`KnowledgeBaseDetailView`, `/projects/:wsId/kbs/:kbId`）**: Scoped breadcrumb + 5-tab workbench putting **`OKF 知识文档` (Tab #1)** first, followed by `资料与数据源` (#2), `知识图谱` (#3), `检索实验室` (#4), and `知识库设置` (#5).

1. **Operate Mode** (Project Sidebar, KB Overview Grid, Sources & Compile Jobs, Cross-KB Agent Q&A, Single-KB Search Lab, Knowledge Graph, Governance & System Monitor): Task completion, scannability, dense operational tables, transparent subsystem health (`/health/ready`), and predictable keyboard-first controls lead.
2. **Read Mode & Immersive Focus Mode** (3-Column Editorial OKF Docs Portal, Provenance Drawer, Graph Node Reader): Calm, high-contrast reading column (`74ch` max measure, `15px` prose, `1.72` line-height) framed by Left OKF Directory Tree (`272px`), structured OKF v0.3 metadata (`type`, `status`, `verified`, `generated`, `sources`, and Grounded Claims), and Right Compact On-This-Page Outline Rail (`244px`, extracted H2/H3 TOC + Claims summary + Related/Backlink pages). One-click **「沉浸阅读」** (with `Esc` exit) hides the outer B-end sidebar and KB detail header chrome, turning any KB into a pure distraction-free documentation portal.

## Core Capabilities & Durable Invariants

- **OKF v0.3 Authoring & Git History**: Every page edit validates/repairs OKF frontmatter, commits to per-KB Git storage, and supports unified diffs and one-click rollback.
- **Grounded Claims Verification**: Claims track versioned evidence (`repo://path#Lx-Ly`, `doc://sourceId#page-N`, `web://url`) and surface `stale` or `unresolved` drift clearly in both Wiki and Sources & Jobs views.
- **Interactive Knowledge Graph**: Zero-CDN Canvas 2D force-directed physics graph with auto-sleep convergence (0% idle CPU on 500-1,000+ node graphs), hover neighbor highlighting, and side-by-side Markdown inspection.
- **Hybrid Retrieval & Streaming Agent Q&A**: Ranked H2 section hits (`hybrid`, `lexical`/BM25, `semantic`/Vector) paired with provenance inspection and SSE streaming answers showing live tool calls, agent mode (`Claude Agent SDK` or `Extractive Fallback`), and clickable citations.
- **Enterprise Governance & Observability**: Multi-tenant workspaces, RBAC roles (`owner`, `admin`, `editor`, `viewer`), one-time secret API keys, paginated Audit Logs with `requestId` and W3C `traceId`, live `/health/ready` probes, and `/docs` OpenAPI Explorer access.
- **Agent-Ready Interface**: Built on `@ui-sdk/react/*` headless behaviors wrapped in shadcn/ui components with accessible control names, `data-agent-secret` masking, `data-agent-confirm` protection on destructive actions, and WebMCP registration (`@ui-sdk/react/agent`).
