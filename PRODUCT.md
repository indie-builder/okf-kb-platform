# OKF-KB Platform Product Context

## Product Essence

OKF-KB is a multi-tenant enterprise Knowledge Base and Wiki platform built on **OKF v0.3** (Open Knowledge Format), **Grounded Claims**, **Git-backed revision history**, hybrid retrieval, and **`@anthropic-ai/claude-agent-sdk`** autonomous agents. Teams ingest documents, codebases, web URLs, and workspace connectors, compile them into verifiable OKF v0.3 wiki pages with versioned evidence links, inspect knowledge topology in an interactive graph, search exact H2 sections, and connect IDEs or coding agents over Remote Streamable HTTP MCP and the `okfkb` CLI.

## Target Users & Real Usage Scene

- **Platform & Backend Engineers**: Maintain architecture wikis, service runbooks, API specs, and codebase references with real Git diffs, rollback safety, and `repo://` claim drift checks.
- **Technical Operations & Knowledge Maintainers**: Upload PDF/DOCX/XLSX/PPTX documentation via Python `docreader`, monitor async compile jobs, resolve stale or unresolved grounding claims, and audit workspace governance events.
- **AI Coding Agents & IDE Power Users**: Query section-level hybrid search (BM25 + Chinese trigram + vector RRF), stream grounded Q&A with transparent `kb_search`/`kb_read` tool traces, and operate both Remote MCP (`/mcp`) and browser WebMCP (`@ui-sdk/react/agent`).

Users operate in high-ambient-light office and engineering workstations across desktop monitors (`1280px+`) and laptop viewports (`1024px-1440px`), with responsive drawer navigation down to tablet and mobile widths.

## Core Surface Modes

1. **Operate Mode** (Console Chrome, Sidebar, Sources & Jobs, Search & Q&A, Knowledge Graph, Settings & Audit Logs): Task completion, scannability, dense operational tables, transparent subsystem health (`/health/ready`), and predictable keyboard-first controls lead.
2. **Read Mode** (Wiki Reader, Provenance Drawer, Graph Node Reader): Calm, high-contrast reading column (`68ch` to `78ch` measure, `15px` prose, `1.72` line-height) framed by crisp OKF v0.3 metadata (`type`, `status`, `verified`, `generated`, `sources`, and Grounded Claims).

## Core Capabilities & Durable Invariants

- **OKF v0.3 Authoring & Git History**: Every page edit validates/repairs OKF frontmatter, commits to per-KB Git storage, and supports unified diffs and one-click rollback.
- **Grounded Claims Verification**: Claims track versioned evidence (`repo://path#Lx-Ly`, `doc://sourceId#page-N`, `web://url`) and surface `stale` or `unresolved` drift clearly in both Wiki and Sources & Jobs views.
- **Interactive Knowledge Graph**: Zero-CDN Canvas 2D force-directed physics graph with auto-sleep convergence (0% idle CPU on 500-1,000+ node graphs), hover neighbor highlighting, and side-by-side Markdown inspection.
- **Hybrid Retrieval & Streaming Agent Q&A**: Ranked H2 section hits (`hybrid`, `lexical`/BM25, `semantic`/Vector) paired with provenance inspection and SSE streaming answers showing live tool calls, agent mode (`Claude Agent SDK` or `Extractive Fallback`), and clickable citations.
- **Enterprise Governance & Observability**: Multi-tenant workspaces, RBAC roles (`owner`, `admin`, `editor`, `viewer`), one-time secret API keys, paginated Audit Logs with `requestId` and W3C `traceId`, live `/health/ready` probes, and `/docs` OpenAPI Explorer access.
- **Agent-Ready Interface**: Built on `@ui-sdk/react/*` headless behaviors wrapped in shadcn/ui components with accessible control names, `data-agent-secret` masking, `data-agent-confirm` protection on destructive actions, and WebMCP registration (`@ui-sdk/react/agent`).
