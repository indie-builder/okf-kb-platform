---
name: OKF-KB Platform Design System
description: High-contrast fintech-precision enterprise knowledge console pairing dark-carbon navigation chrome with crisp light Operate and Read workspaces on @ui-sdk/react and Tailwind CSS v4.
colors:
  brand-blue: "#3782FF"
  brand-blue-deep: "#256FE8"
  brand-blue-ink: "#1B5FD6"
  brand-blue-soft: "#E6F0FF"
  verified-emerald: "#00C352"
  verified-emerald-ink: "#007A33"
  verified-emerald-soft: "#E6F9EE"
  warning-amber: "#F59E0B"
  warning-amber-ink: "#9A4A00"
  warning-amber-soft: "#FFF7E6"
  critical-red: "#D92D20"
  critical-red-ink: "#B42318"
  critical-red-soft: "#FEF3F2"
  carbon-base: "#0F0F10"
  carbon-elevated: "#161617"
  carbon-active: "#1C1C1D"
  carbon-hover: "#262626"
  carbon-border: "#303032"
  carbon-border-strong: "#3E3E3F"
  canvas-white: "#FFFFFF"
  canvas-cool: "#F5F7FA"
  surface-subtle: "#F1F2F4"
  hairline-border: "#E5E7EB"
  control-border: "#D1D5DB"
  ink-primary: "#0F0F10"
  ink-secondary: "rgba(15, 15, 16, 0.7)"
  dark-ink-primary: "#FFFFFF"
  dark-ink-secondary: "rgba(255, 255, 255, 0.7)"
typography:
  doc-title:
    fontFamily: "Poppins, MiSans VF, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  section-heading:
    fontFamily: "Poppins, MiSans VF, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  card-title:
    fontFamily: "Poppins, MiSans VF, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.01em"
  body-read:
    fontFamily: "Poppins, MiSans VF, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.72
  body-operate:
    fontFamily: "Poppins, MiSans VF, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  ui-control:
    fontFamily: "Poppins, MiSans VF, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.4
  mono-data:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.5
    fontFeature: "tnum"
rounded:
  badge: "8px"
  control: "10px"
  overlay: "12px"
  card: "16px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "28px"
components:
  button-primary:
    backgroundColor: "{colors.brand-blue-deep}"
    textColor: "{colors.dark-ink-primary}"
    typography: "{typography.ui-control}"
    rounded: "{rounded.card}"
    padding: "8px 16px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.brand-blue}"
  button-outline:
    backgroundColor: "{colors.canvas-white}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.ui-control}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
    height: "32px"
  card-primary:
    backgroundColor: "{colors.canvas-white}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.card}"
    padding: "20px"
  input-default:
    backgroundColor: "{colors.canvas-white}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.ui-control}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
    height: "32px"
  badge-verified:
    backgroundColor: "{colors.verified-emerald-soft}"
    textColor: "{colors.verified-emerald-ink}"
    rounded: "{rounded.badge}"
    padding: "2px 8px"
---

# Design System: OKF-KB Platform

## Overview

**Creative North Star: "Precision Fintech Ledger"**

OKF-KB adopts a crisp, high-trust enterprise console language harmonized with PayerMax's visual grammar: deep dark-carbon navigation chrome (`#0F0F10`) framing luminous white and cool-neutral (`#FFFFFF` / `#F3F4F6`) workspaces, electric fintech cobalt (`#3782FF`) for focus and primary intent, and vivid emerald (`#00C352`) reserved strictly for verified OKF provenance, healthy infrastructure probes, and completed jobs.

The platform embodies a signature **「B 端知识治理 + 一键沉浸文档阅读」(Operate + Read Dual-Surface)** architecture across a three-level Project-centric Chinese B-end Console without visual drift. **Operate** surfaces (project sidebar, KB overview KPI & card grid, sources/compile pipelines, cross-KB Agent Q&A, single-KB search lab, RBAC/API-key/audit governance tables, and `/health/ready` system monitor) prioritize scan speed, fixed rem scales, tabular numeric alignment, and familiar controls. **Read** surfaces (the 3-column OKF Docs Portal, immersive focus reader, provenance drawer, and graph node reader) shift into a calm editorial reading column (`74ch` max measure, `15px` prose at `1.72` line-height) flanked by the OKF directory tree and an on-this-page H2/H3 outline & backlinks rail.

We deliberately reject neon glow effects, generic gradient text, nested card-in-card cages, eyebrow kickers above headings, and one-sided accent bars on rounded containers.

**Key Characteristics:**

- Dark-carbon architectural shell (`#0F0F10` / `#161617`) paired with crisp white document and card surfaces (`#FFFFFF`).
- Generous fintech geometry: `16px` cards and modals, `12px` floating overlays, `10px` console controls, and `8px` semantic badges.
- Strict headless accessibility foundation via `@ui-sdk/react/*` wrapped in Tailwind CSS v4 + shadcn/ui components (`apps/web/src/components/ui/*`).
- Native agent readiness (`@ui-sdk/react/agent` + WebMCP) with accessible labels, secret masking, and confirmation gates on destructive actions.

## Colors

A restrained monochromatic carbon-and-white ledger punctuated by calibrated PayerMax Cobalt Blue and Verified Emerald, with semantic status tints used exclusively for real system state.

### Primary

- **Brand Cobalt** (`#3782FF`): Active focus rings, active top-bar tab underline, primary hover states, highlighted graph edges, and `Overview` graph nodes.
- **Deep Cobalt** (`#256FE8`): Primary solid button fill for guaranteed WCAG AA white-text legibility (`4.65:1` contrast with `#FFFFFF`).
- **Cobalt Ink** (`#1B5FD6`): Interactive links, selected tree/tab text, and citation labels on light surfaces (`5.4:1` on `#FFFFFF`, `5.0:1` on `#E6F0FF`).
- **Cobalt Tint** (`#E6F0FF`): Selected state background for tree items, search score chips, citation buttons, and text selection (`::selection`).

### Semantic

- **Verified Emerald** (`#00C352`): OKF `verified` icons, healthy readiness status dots, completed pipeline nodes, and `Reference` graph nodes (`8.1:1` on `#0F0F10`).
- **Emerald Ink** (`#007A33`) on **Emerald Soft** (`#E6F9EE`): Verified badges, ready probes, and diff additions (`5.4:1` text contrast).
- **Warning Amber** (`#F59E0B`) / **Amber Ink** (`#9A4A00`) on **Amber Soft** (`#FFF7E6`): Draft status, degraded readiness, running compile jobs, and `stale` claim drift (`5.8:1` contrast).
- **Critical Red** (`#D92D20`) / **Red Ink** (`#B42318`) on **Red Soft** (`#FEF3F2`): Destructive actions, errors, failed jobs, and `unresolved` grounding issues (`6.1:1` contrast).

### Neutral Light (Main Workspace)

- **Pure White** (`#FFFFFF`): Primary cards, wiki document canvas, topbar, popovers, and drawers.
- **Cool Canvas** (`#F3F4F6`): Secondary workspace ground, tree pane, search column, and metadata strips.
- **Subtle Surface** (`#F1F1F1`): Secondary buttons, segmented-control tracks, and inline code chips.
- **Hairline Border** (`#E7E7E7`): Card borders, table row rules, and layout dividers.
- **Control Border** (`#C6C8CB`): Interactive input, select trigger, and outline button edges (`>= 3:1` against inputs/focus transitions).
- **Primary Ink** (`#0F0F10`): Headings, primary labels, and active text (`19.2:1` on `#FFFFFF`).
- **Secondary Ink** (`rgba(15, 15, 16, 0.70)`): Descriptions, timestamps, and table headers (`8.3:1` on `#FFFFFF`).

### Dark Carbon Chrome (Sidebar & Code)

- **Carbon Base** (`#0F0F10`): Persistent navigation sidebar, optional dark Knowledge Graph canvas, and code blocks.
- **Carbon Elevated** (`#161617`): Sidebar workspace selector, graph tooltips, and brand mark frame.
- **Carbon Active** (`#1C1C1D`): Selected sidebar knowledge base item paired with full `1px` `#303032` border.
- **Carbon Hover** (`#262626`): Sidebar item pointer hover surface.
- **Carbon Hairline** (`#303032`) / **Carbon Strong** (`#3E3E3F`): Dark-chrome dividers and focused control outlines.
- **Dark Primary Ink** (`#FFFFFF`) / **Dark Secondary Ink** (`rgba(255, 255, 255, 0.70)`): High-contrast navigation typography (`19.2:1` and `11.1:1` on `#0F0F10`).

### WCAG Contrast Pairing Matrix

| Foreground               | Background | Ratio  | Usage                                           |
| ------------------------ | ---------- | ------ | ----------------------------------------------- |
| `#0F0F10`                | `#FFFFFF`  | 19.2:1 | Headings, primary workspace ink                 |
| `rgba(15, 15, 16, 0.70)` | `#FFFFFF`  | 8.3:1  | Secondary copy, metadata labels                 |
| `#FFFFFF`                | `#256FE8`  | 4.65:1 | Primary CTA button text                         |
| `#1B5FD6`                | `#E6F0FF`  | 5.0:1  | Selected tree items, citations, accent badges   |
| `#007A33`                | `#E6F9EE`  | 5.4:1  | Verified status pills, healthy readiness labels |
| `#9A4A00`                | `#FFF7E6`  | 5.8:1  | Draft & stale drift warning pills               |
| `#B42318`                | `#FEF3F2`  | 6.1:1  | Unresolved drift & error banners                |
| `#FFFFFF`                | `#0F0F10`  | 19.2:1 | Sidebar active labels, graph tooltips           |
| `#00C352`                | `#0F0F10`  | 8.1:1  | Dark-surface verified indicator & graph nodes   |

**The Dual-Blue Contrast Rule.** Use `#3782FF` for non-text focal geometry (focus rings, tab underlines, active icons, graph edges, and hover fills) and step down to `#256FE8` / `#1B5FD6` whenever small text sits on or inside blue so every interactive control clears WCAG AA `4.5:1`.

**The Signal-Only Emerald Rule.** Reserve `#00C352` strictly for verified truth (OKF `verified` checks, healthy `/health/ready` probes, `complete` jobs, and grounded claims); never use emerald for decorative backgrounds or secondary navigation.

## Typography

**Primary UI & Reading Font:** `"Poppins", "MiSans VF", "Source Han Sans SC", "Helvetica Neue", Arial, sans-serif` (loaded via Google Fonts for `Poppins` weights 400-700 with clean CJK system fallbacks). Geometric, balanced proportions give Operate controls fintech crispness while keeping Read-mode prose calm and scannable across English and Chinese OKF wikis.

**Code & Data Font:** `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` with `font-variant-numeric: tabular-nums` exclusively for Git SHAs, file paths, section anchors, relevance scores, latencies, request/trace IDs, diffs, and JSON/TOML snippets.

### Hierarchy

- **Doc Title** (`700`, `1.75rem` / `28px`, line-height `1.2`, tracking `-0.025em`): Wiki page `<h1>` titles in Read mode.
- **Section Heading** (`700`, `1.25rem` / `20px`, line-height `1.3`, tracking `-0.02em`): View headers in Sources & Jobs and Settings.
- **Card Title / Subheading** (`600`, `0.9375rem` / `15px`, line-height `1.35`): Card headers, drawer titles, and Markdown `<h3>`.
- **Read Prose** (`400`, `0.9375rem` / `15px`, line-height `1.72`, measure `<= 78ch`): Rendered OKF Markdown paragraphs and lists.
- **Operate Body** (`400`, `0.875rem` / `14px`, line-height `1.5`): Console defaults, chat turns, and claims statements.
- **UI Control & Table** (`500`, `0.8125rem` / `13px`, line-height `1.4`): Buttons, inputs, tabs, tree rows, and data table cells.
- **Mono Metadata** (`500`, `0.75rem` / `12px`, line-height `1.5`, `tabular-nums`): SHAs, scores, timestamps, request/trace IDs, and badges.

## Layout

**PayerMax Precision Knowledge Console — Flush Dark-Carbon Contextual Drill-Down Sidebar paired with Project-Wide Unified Linear Content Architecture.**

Full-viewport application shell (`height: 100%`, `overflow: hidden`) pairing a flush `#0F0F10` dark-carbon left navigation rail (`border-r border-[#262626]`) with a crisp pure `#FFFFFF` right content surface (`#FAFAFB` secondary toolbars and rails, `#EAECEF` / `#ECEEF2` 1px hairlines) and canonical hierarchical History API routes (`/projects/:wsId/kbs`, `/projects/:wsId/kbs/:kbId/{wiki,ask,sources,quality,integrations,settings}`, `/projects/:wsId/chat`, `/projects/:wsId/governance/{members,api-keys,audit}`, `/projects/:wsId/system`), with lossless `replaceState` legacy redirects (`/graph` → `/wiki?mode=graph`, `/search` → `/wiki?mode=search`, `/sync` → `/sources?focus=sync`, `/jobs` → `/quality`):

- **Three-State Contextual Drill-Down Sidebar (`240px` ⇄ `64px` Icon Rail)**:
  - Owns the single desktop `PanelLeftClose`/`PanelLeftOpen` collapse control (zero duplicate toggles in page headers; persisted in `localStorage` `okf_kb_sidebar_collapsed_v1`). Zero `⌘K` / keyboard-shortcut clutter. All 3 sidebar states share the same calm `/health/ready` `ConnectionPopover` footer (with quick link to `系统与监控` gated to admins) rather than duplicating compile/export buttons in chrome.
  - **RBAC Sidebar Pruning**: `viewer` sees 2 State A + 3 State B items (`知识库体系`, `跨库智能问答`; `知识文档`, `智能问答`, `开放接入`); `editor` sees 2 State A + 6 State B items; `admin`/`owner` sees 4 State A + 6 State B items (+ `项目治理`, `系统与监控`).
  - **State A — Primary Sidebar** (`/kbs`, `/chat`, `/system`): `52px` brand header (`OKF-KB v0.3`), unified `@ui-sdk/react/menu` Project Switcher (with `+ 新建项目` tucked cleanly inside the dropdown menu — zero protruding external `+` button), grouped sections (**工作台**: `知识库体系`, `跨库智能问答`; **项目与系统** for `admin`/`owner`: `项目治理` with drill-down chevron, `系统与监控`) with soft cobalt active tint (`bg-[#3782FF]/14` + `#3782FF` icon), and `ConnectionPopover` footer.
  - **State B — Knowledge Base Secondary Sidebar** (`/kbs/:kbId/:kbView`): `52px` `← 返回知识库体系` bar, dark `#161617` KB identity card (mode icon, KB name, `{mode} · {pageCount} 篇文档`), 3 user-story grouped menu sections (**使用知识**: `知识文档` `[文档 | 检索 | 图谱]`, `智能问答`; **生产与保鲜**: `资料接入` with live count, `更新与质量` with live compile spinner or combined drift + open feedback badge; **接入与配置**: `开放接入`, `知识库设置`), and `ConnectionPopover` footer.
  - **State C — Governance Secondary Sidebar** (`/governance/:govView`): `52px` `← 返回工作台` bar, dark `#161617` governance identity card (`项目治理` · workspace name), 2 pure governance sections (**访问控制**: `成员与权限 (RBAC)`, `API 密钥`; **安全合规**: `审计日志`), and `ConnectionPopover` footer.
  - **Collapsed `64px` Icon Rail Parity**: In States B & C, renders centered `ArrowLeft` back button + `PanelLeftOpen` expand button + secondary icon buttons with right-side `@ui-sdk/react/tooltip` labels + compact health-dot `ConnectionPopover` footer. Collapses away completely in **「沉浸阅读」 (Immersive Reader Focus Mode)**.
- **Project-Wide Unified Linear Content Primitives (`apps/web/src/components/layout/PageShell.tsx`)**:
  - Zero nested horizontal tab bars anywhere in the content area and zero outer gray boxes wrapping tables.
  - **`PageShell`**: Full-height pure `#FFFFFF` flex column (`flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white`).
  - **`PageHeader`**: Strictly fixed **`52px`** (`h-[52px] border-b border-[#EAECEF] bg-white px-6`) across all views — left `16px` icon + `15px font-semibold` title + inline count pill/meta (plus stationary 3-state `文档 | 检索 | 图谱` `SegmentedControl` inside `知识文档`); right consistent `h-8` controls with at most one primary cobalt CTA.
  - **`PageToolbar`**: Strictly fixed **`44px`** (`h-[44px] border-b border-[#EAECEF] bg-[#FAFAFB] px-6`) for search, filter pills, inline tabular telemetry, and view toggles.
  - **`PageSettingBody` / `PageSettingSection` / `PageSettingRow`**: Centered `max-w-[840px]` (`max-w-[900px]` for code-heavy integration specs) Linear Settings horizontal 2-column rows (`grid-cols-[minmax(200px,280px)_1fr]`) separated by `1px solid #F1F2F4` hairlines.
- **Three Canonical Content Patterns Across All Console Views**:
  - **Pattern A — Edge-to-Edge Hairline Lists, Metric Strips & Tables** (`KnowledgeBaseListView`, `SourcesJobsView` `sources` & `quality`, `ProjectGovernanceView` `members`, `api-keys`, `audit`): Pure `#FFFFFF` full-bleed rows (`48px–56px` height, `1px solid #ECEEF2` dividers, `#F8FAFC` hover), unified `资料接入` (compact embedded auto-sync channel strip + 2-step Guided Connect Wizard + conditional pending-compile handoff banner + multi-select batch toolbar + **Source Chunk Preview Drawer** `@ui-sdk/react/drawer` + full-page dropzone), unified `更新与质量` (`52px` 4-cell telemetry bar, collapsible 4-stage horizontal compile rail, Q&A Feedback Governance Queue `KbFeedbackQueue`, and per-document grounding drift & verification health table), and Card-default (`卡片 | 列表`) KB overview with `向此库提问` / `资料接入` / `更新与质量` / `开放接入` actions (and zero security audit logs mixed beneath KB cards).
  - **Pattern B — Full-Height Master-Detail Split Panes** (`WikiView`, `KbSearchLabView`, `CrossKbChatView`, `GraphView`): `1px solid #EAECEF` vertical dividers with `#FAFAFB` secondary rails — unified `知识文档` switching cleanly inside `PageHeader` between 3-pane Commercial Docs Portal (`260px` icon tree with tree-to-search handoff | `74ch` editorial reader with human-readable citations & prev/next navigation | `268px` TOC & provenance rail), 2-pane `检索` (`42%` ranked H2 hits with visual relevance bars, dynamic starter queries & recent history | `58%` live Markdown & Grounded Claims preview or Index Readiness Overview), and 2-pane `图谱` (**light `#F8FAFC` architectural dot-grid canvas by default** with floating bottom-right Map Controls HUD & optional dark-canvas toggle | `320px`/`420px` summary/hub ranking & node reader); plus 2-pane Q&A (`CrossKbChatView` in both Cross-KB `/chat` and locked single-KB `/ask` modes).
  - **Pattern C — Linear Settings & Integration Specs** (`KnowledgeBaseDetailView` `settings`, `KbIntegrationsView` `integrations`, `SystemMonitorView`): Clean horizontal rows, KB-scoped Remote MCP (`/mcp?kbId=` & `X-OKF-KB-Id`) + CLI + cURL specs in `开放接入`, and pure infrastructure `/health/ready` probes + single-source-of-truth console connection config in `系统与监控`.
- **Spacing Rhythm**: `4px` base step (`8px` control gaps, `12px` form rows, `16px–24px` section horizontal padding, strictly fixed `52px` headers and `44px` toolbars).

## Elevation & Depth

**The Single-Elevation Rule.** Declare elevation once: flat workspace panels and cards use a `1px solid #E7E7E7` hairline border on `#F3F4F6` with zero drop shadow; floating overlays escape the flow with an offset soft shadow and subtle ring, never a thick border stacked under a wide shadow.

### Shadow Vocabulary

- **Overlay Menu / Select**: `0 12px 28px -4px rgba(15, 15, 16, 0.18)` with `1px` `#E7E7E7` ring.
- **Popover / Toast**: `0 14px 36px -6px rgba(15, 15, 16, 0.20)`.
- **Modal Dialog / Alert Dialog**: `0 20px 50px -12px rgba(15, 15, 16, 0.28)` over `rgba(15, 15, 16, 0.50)` backdrop.
- **Dark Graph Tooltip**: `0 12px 28px -4px rgba(0, 0, 0, 0.45)` on `#161617` with `1px solid #303032`.

## Shapes

Generous fintech curvature scaled to container hierarchy:

- **Primary Cards, Dialogs & Primary Pill-Scale Buttons**: `16px` (`rounded-2xl`) for clean, calm structural framing.
- **Popovers, Select Menus, Drawers & Code Blocks**: `12px` (`rounded-xl`).
- **Console Controls (Inputs, Small Buttons, Selects, Segmented Tracks, Sidebar Items)**: `10px` (`rounded-[10px]`).
- **Compact Badges, Inline Code, Inner Tab Pills & Graph Legend Swatches**: `8px` (`rounded-lg`) down to `3px` for tiny color swatches.

## Components

### Iconography & Brand Mark

- **Icon Library**: `lucide-react` rendered consistently at `strokeWidth={1.65}` (enforced globally via `svg.lucide { stroke-width: 1.65; }`) to harmonize with crisp `1.5px` fintech geometric line icons. Every decorative icon inside a labeled control carries `aria-hidden="true"`.
- **OKF-KB Brand Mark**: Original geometric emblem in `App.tsx` combining a rounded `#3782FF` vertical knowledge bar linked to `#FFFFFF` and `#00C352` verification nodes on `#161617` / `#303032` carbon chrome.

### Headless `@ui-sdk/react/*` + shadcn/ui Wrapper Architecture

- Stylesheet order invariant: `@import "@ui-sdk/core/layer.css";` is line 1 of `apps/web/src/styles.css`, strictly above `@import "tailwindcss";`.
- Every wrapper in `apps/web/src/components/ui/` imports strictly from its dedicated `@ui-sdk/react/<component>` entry and styles state through Tailwind `data-*` variants (`data-selected:`, `data-checked:`, `data-open:`, `data-highlighted:`, `data-starting-style:`, `data-ending-style:`, `data-disabled:`, `data-type=`).
- Component inventory: `button`, `checkbox`, `input`, `textarea`, `field`, `tabs`, `segmented-control`, `dialog`, `drawer`, `alert-dialog`, `popover`, `select`, `dropdown-menu`, `tree`, `collapsible`, `progress`, `pagination`, `tooltip`, `toast`, `separator`, plus pure structural `badge`, `card`, and `table`.
- **Reusable AI Elements (`apps/web/src/components/ai-elements/*`) + Vercel AI SDK (`@ai-sdk/react` `useChat`)**: Chat interfaces (`CrossKbChatView` and future embedded assistants) use standard `useChat` + `DefaultChatTransport` against `POST /api/v1/chat` (Claude Agent SDK wrapped in `createUIMessageStreamResponse`) and compose reusable shadcn AI Elements (`Conversation`, `Message`, `MessageResponse`, `MessageActions`, `Tool`, `Sources`, `PromptInput`, `Suggestions`) backed directly by `@ui-sdk/react/*` primitives with zero Radix dependencies.
- **Non-Modal Popups & Exact-Fit Crisp Focus System**:
  - `Select` and `DropdownMenu` default strictly to `modal={false}` so outside pointer clicks dismiss the popup AND pass straight through to the clicked target (no scroll-lock or click-swallowing); only true dialogs/drawers (`Dialog`, `AlertDialog`, `Drawer`) stay modal.
  - `InputGroup` provides `InputGroupContext` so any child `Input` renders completely bare (`border-0 shadow-none ring-0`), leaving only the outer `InputGroup` frame to draw borders and focus rings with zero misalignment.
  - All form controls (`Input`, `InputGroup`, `Textarea`, `SelectTrigger`) share a crisp `rounded-[8px] border-[#D8DCE3]` perimeter and use an exact-fit non-blurry active/focus/open border (`border-[#3782FF] shadow-[inset_0_0_0_1px_#3782FF]`) with zero blurry outer halo. Dropdown popups distinguish calm neutral hover (`#F3F4F6`) from PayerMax cobalt selected state (`#E6F0FF/70` + `#1B5FD6` + `#3782FF` checkmark).
- Element overrides use ui-sdk's `render` prop (never `as`).

### Motion & Canvas 2D Knowledge Graph Physics

- Interactive UI transitions run `150ms-180ms` using `cubic-bezier(0.22, 1, 0.36, 1)` on explicit properties (`background-color`, `border-color`, `color`, `opacity`, `transform`), honoring `@media (prefers-reduced-motion: reduce)`.
- **Signature Component (Knowledge Graph)**: Pure React/TS Canvas 2D force-directed physics (`GraphView.tsx`) tracking average kinetic energy (`ENERGY_EPSILON = 0.02`) and consecutive settled frames (`SETTLE_FRAME_LIMIT = 12`). Once converged, the `requestAnimationFrame` loop terminates cleanly (`0%` idle CPU even on 500-1,000 node graphs) and wakes on demand for pointer drag, pan, zoom, hover, click, resize, filter, or re-layout. Node colors map OKF types to `#3782FF` (`Overview`), `#00C352` (`Reference`), `#4A7FF3` (`Section`), `#256FE8` (`Architecture`), `#7C3AED` (`Concept`), `#F59E0B` (`Tutorial`), and `#D92D20` (`Runbook`).

### 操作层级与高危二次确认规范

- **主操作外露，次要与高危操作一律收拢至 `···` (`MoreHorizontal`) 更多菜单**：卡片、表格行与工具栏上严禁出现裸露的删除 / 垃圾桶 / 吊销 / 移除按钮。所有次要操作（如编译、导出、测试连接、同步日志、暂停/启用）与全部高危操作统一收纳进基于 `@ui-sdk/react/menu` 封装的 `DropdownMenu`（`apps/web/src/components/ui/dropdown-menu.tsx`），并在常规项与高危项之间使用 `DropdownMenuSeparator` 明确分隔。
- **高危操作强制二步确认（`···` 菜单 -> `AlertDialog` 确认框）**：点击任何高危菜单项（删除知识库、删除 OKF 页面、删除资料、删除同步连接、移除项目成员、吊销 API 密钥、回滚历史版本、删除本地会话）均须弹出 `@ui-sdk/react/alert-dialog` 二次确认框，明确标出目标资源名称与影响范围，并在确认按钮上标注 `data-agent-confirm="<plain human impact>"`。
- **低输入成本与 2 步外部平台接入向导规范**：全站弹窗与表单遵循「能选不填、能推导不问、默认收起高级项」原则——语言/接入端点/目录/分支均使用单标签 `<Select>`，Markdown 粘贴自动提取 `# 标题` 与 `.md` 文件名，网页抓取自动由 URL 推导名称，Git 提交与项目/知识库/API 密钥均提供一键预设胶囊；外部平台同步采用轻量 **2 步引导向导**（`1 认证与定位`：仅 1–2 个链接或凭据字段触发自动识别与远端发现 -> `2 确认范围与同步`：点选仓库/项目/空间、分支下拉与可选目录树 + 默认折叠的 `@ui-sdk/react/collapsible` 高级选项 + 一键「完成接入并立即同步」）。

### Accessibility & Agent-Ready Rules

- Browser bridge initialized in `apps/web/src/lib/agent.ts` via `createAgent` and WebMCP `registerTools` (`@ui-sdk/react/agent`).
- Every interactive control has an accessible name (`FieldLabel`, `SelectLabel`, `DialogTitle`, `DrawerTitle`, `AlertDialogTitle`, `PopoverTitle`, or explicit `aria-label`).
- Secrets (API key inputs, connector tokens) carry `data-agent-secret`; one-time created API key banners carry `data-agent-hidden`.
- Every destructive action (delete page, Git rollback, remove source, revoke API key, delete KB) gates behind an `AlertDialog` with `data-agent-confirm="<plain human impact>"` on `<AlertDialogClose value="confirm">`.

## Do's and Don'ts

### Do:

- **Do** keep `@import "@ui-sdk/core/layer.css";` as the very first line of `apps/web/src/styles.css` above `@import "tailwindcss";`.
- **Do** import every headless primitive from its per-component entry (`@ui-sdk/react/select`, `@ui-sdk/react/tree`, `@ui-sdk/react/drawer`) and compose via `apps/web/src/components/ui/*`.
- **Do** use `#256FE8` / `#1B5FD6` for blue text/solid fills carrying small white copy, `#3782FF` for focus rings/underlines/graph accents, and `#00C352` / `#007A33` strictly for verified or healthy states.
- **Do** use `JetBrains Mono` with `tabular-nums` for commit SHAs, latencies, scores, pagination counters, `requestId`, and `traceId`.
- **Do** always default to Card view (`卡片`, `"grid"`) and place `卡片` first in the switcher (`卡片 | 列表`) whenever any view provides a Card vs Table/List toggle (e.g., `KnowledgeBaseListView`).
- **Do** keep every `<SelectItem>` and toolbar filter dropdown option as a single crisp label (e.g., `全部类型` / `混合库` / `文档库` / `代码库`, `智能检索` / `精确匹配`, `仅手动` / `每 15 分钟` / `每小时` / `每 6 小时` / `每天` / `自定义周期`, `所有者` / `管理员` / `编辑者` / `只读成员`), stripping auxiliary descriptions, secondary badges, and parenthetical English/code explanations inside dropdown menus.
- **Do** consolidate search-bar filter enums into clean `<Select>` dropdowns inside `PageToolbar` instead of sprawling radio-pill trails.
- **Do** wrap every destructive action in `AlertDialog` with `data-agent-confirm` on the confirming close button.

### Don't:

- **Don't** hand-roll `role="tablist"`, `role="dialog"`, `role="listbox"`, `role="radiogroup"`, or `role="tree"`, or place bare `<button>`/`<select>`/`<textarea>` controls inside views.
- **Don't** place one-sided vertical accent bars (`border-l-2`) on rounded sidebar items or cards; use full `1px` borders (`#303032` on dark, `#E7E7E7` on light) and surface tinting (`#1C1C1D`, `#E6F0FF`).
- **Don't** use gradient text, eyebrow kickers above headings, nested cards inside cards, or idle `requestAnimationFrame` loops when the knowledge graph is stationary.
- **Don't** copy third-party logos verbatim; maintain OKF-KB's original geometric mark harmonized with the token palette.
- **Don't** use `transition: all` or omit `@media (prefers-reduced-motion: reduce)`.
