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
  canvas-cool: "#F3F4F6"
  surface-subtle: "#F1F1F1"
  hairline-border: "#E7E7E7"
  control-border: "#C6C8CB"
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

### Dark Carbon Chrome (Sidebar, Dark Graph & Code)

- **Carbon Base** (`#0F0F10`): Persistent navigation sidebar, dark Knowledge Graph canvas, and code blocks.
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

**Linear-Inspired Inset Workspace Shell paired strictly with the PayerMax Color Palette (zero Linear purple).**

Full-viewport application shell (`height: 100%`, `overflow: hidden`) framed by `#0F0F10` dark carbon and driven by clean History API routes (`/projects/:wsId/kbs`, `/projects/:wsId/kbs/:kbId`, `/projects/:wsId/chat`, `/projects/:wsId/governance`, `/projects/:wsId/system`) with independent scroll regions per work pane:

- **Outer Frame & Inset Floating Canvas**: Outer full-viewport `#0F0F10` frame holds a smooth click-to-collapse sidebar (`232px` expanded ⇄ `56px` icon rail, persisted in `localStorage`) on the left and a floating **inset rounded workspace surface** (`my-2 mr-2 ml-0 rounded-xl border border-[#262626] bg-[#FFFFFF] shadow-sm`) on the right. In **「沉浸阅读」 (Immersive Reader Focus Mode)**, the sidebar and outer margins collapse away so the OKF Docs Portal occupies 100% of the viewport cleanly.
- **Level 1 Slim Collapsible Project Sidebar (`232px` ⇄ `56px` Icon Rail)**:
  - Compact `44px` top row combining OKF-KB mark, Project Switcher (`@ui-sdk/react/select`), New KB button, and `PanelLeftClose`/`PanelLeftOpen` collapse/expand toggle.
  - Tight `28px`-row navigation items (`知识库体系`, `跨库智能问答`, `项目治理`, `系统与监控`); when collapsed to `56px`, switches smoothly to a centered icon rail with right-side `@ui-sdk/react/tooltip` labels.
  - **Collapsible Project KB Tree (`@ui-sdk/react/collapsible`)**: Direct 1-click access to every Knowledge Base in the active project with `#00C352`/`#3782FF` status dots and tabular page counts.
  - Compact footer hosting `/health/ready` `ConnectionPopover` (full pill when expanded, compact health-dot trigger when collapsed).
- **Unified `44px` (`h-11`) Single-Line Top Context Bar**: Every view shares one compact `44px` border-bottom header hosting the sidebar collapse/expand button, breadcrumb/title, inline sub-tabs or view switchers, and at most one primary `#256FE8`/`#3782FF` `h-7` CTA.
- **Level 2 Linear High-Density KB List (default) + Card Grid Toggle (`KnowledgeBaseListView`)**:
  - Sleek single-line inline telemetry bar (`bg-[#FAFAFB] border-b border-[#E7E7E7]`): `N 知识库 · M 可读文档 · K 数据源 · J Claims 漂移` + inline filter input & mode segmented filter.
  - **Default Linear List View**: `44px` rows separated by `1px` `#E7E7E7` hairlines (`hover:bg-[#F6F8FB]`) showing status dot, mode icon, KB name, 1-line description, hover/focus-revealed quick actions (`阅读文档`, `管理资料`, `编译`, `导出`, `删除`), and right-aligned tabular metadata (`N 文档 · M 源 · OKF v0.3 · updated`). Card Grid remains available via the `卡片` toggle.
- **Level 3 Single-KB Workbench (`KnowledgeBaseDetailView`)**: Unified `44px` header integrating back link, KB breadcrumb, inline 5-tab navigation (`OKF 文档` #1, `资料与同步` #2, `知识图谱` #3, `检索实验` #4, `设置` #5), export, and compile actions.
- **Work Panes**:
  - **OKF 知识文档 (3-Column Docs Portal + Linear Property Inspector)**: Independently collapsible `240px` left OKF directory tree (`bg-[#FAFAFB]`, toolbar `目录树` toggle) + `72ch` calm center reading column + independently collapsible `252px` right **Linear Property Inspector Rail** (`>= 1024px`, `bg-[#FAFAFB]`, toolbar `属性/大纲` toggle) displaying key-value property rows (`状态`, `类型`, `校验`, `来源`, `版本`, `标签`, `证据源`) above `1px` hairlines separating **本页大纲 (H2/H3 TOC)** and **关联文档 / 反向引用**. Edit mode uses a 50/50 split editor + live preview above `1120px`.
  - **资料与同步 (`SourcesJobsView` + `ExternalSyncPanel`)**: 3-tab workbench (`手动接入与数据源`, `外部平台同步` powered dynamically by `/api/v1/connectors/plugins`, and `编译任务与漂移`).
  - **知识图谱 (`GraphView`)**: Full-bleed Canvas 2D stage + `440px` (`360px` <= `1120px`) side-by-side Markdown reader.
  - **检索实验室 (`KbSearchLabView`) & 跨库智能问答 (`CrossKbChatView`)**: Single-KB Hybrid/BM25/Vector search with `ProvenanceDrawer`, and multi-KB streaming Claude Agent SDK chat with `256px` KB scope & session rail.
  - **项目治理 (`ProjectGovernanceView`) & 系统与监控 (`SystemMonitorView`)**: Inline 44px headers over RBAC members, one-time API keys, MCP/CLI quickstart, paginated Audit Logs, and `/health/ready` 5-probe monitor.
- **Spacing Rhythm**: `4px` base step (`44px` context headers and list rows, `28px` sidebar items, `8px` control gaps, `16px-20px` card padding).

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
- Component inventory: `button`, `checkbox`, `input`, `textarea`, `field`, `tabs`, `segmented-control`, `dialog`, `drawer`, `alert-dialog`, `popover`, `select`, `tree`, `collapsible`, `progress`, `pagination`, `tooltip`, `toast`, `separator`, plus pure structural `badge`, `card`, and `table`.
- Element overrides use ui-sdk's `render` prop (never `as`).

### Motion & Canvas 2D Knowledge Graph Physics

- Interactive UI transitions run `150ms-180ms` using `cubic-bezier(0.22, 1, 0.36, 1)` on explicit properties (`background-color`, `border-color`, `color`, `opacity`, `transform`), honoring `@media (prefers-reduced-motion: reduce)`.
- **Signature Component (Knowledge Graph)**: Pure React/TS Canvas 2D force-directed physics (`GraphView.tsx`) tracking average kinetic energy (`ENERGY_EPSILON = 0.02`) and consecutive settled frames (`SETTLE_FRAME_LIMIT = 12`). Once converged, the `requestAnimationFrame` loop terminates cleanly (`0%` idle CPU even on 500-1,000 node graphs) and wakes on demand for pointer drag, pan, zoom, hover, click, resize, filter, or re-layout. Node colors map OKF types to `#3782FF` (`Overview`), `#00C352` (`Reference`), `#4A7FF3` (`Section`), `#256FE8` (`Architecture`), `#7C3AED` (`Concept`), `#F59E0B` (`Tutorial`), and `#D92D20` (`Runbook`).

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
- **Do** wrap every destructive action in `AlertDialog` with `data-agent-confirm` on the confirming close button.

### Don't:

- **Don't** hand-roll `role="tablist"`, `role="dialog"`, `role="listbox"`, `role="radiogroup"`, or `role="tree"`, or place bare `<button>`/`<select>`/`<textarea>` controls inside views.
- **Don't** place one-sided vertical accent bars (`border-l-2`) on rounded sidebar items or cards; use full `1px` borders (`#303032` on dark, `#E7E7E7` on light) and surface tinting (`#1C1C1D`, `#E6F0FF`).
- **Don't** use gradient text, eyebrow kickers above headings, nested cards inside cards, or idle `requestAnimationFrame` loops when the knowledge graph is stationary.
- **Don't** copy third-party logos verbatim; maintain OKF-KB's original geometric mark harmonized with the token palette.
- **Don't** use `transition: all` or omit `@media (prefers-reduced-motion: reduce)`.
