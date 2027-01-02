---
name: OKF-KB Platform Design System
description: "Alabaster Studio & Obsidian Ink — 双平面单侧栏 AI 知识工作台、Emil Kowalski Design Engineering 工艺、@ui-sdk/react 与 Tailwind CSS v4。"
colors:
  shell: "#F4F5F7"
  canvas: "#FFFFFF"
  surface-subtle: "#F8F9FB"
  surface-muted: "#EFF1F5"
  surface-hover: "rgba(15, 23, 42, 0.045)"
  surface-active: "rgba(15, 23, 42, 0.08)"
  action-primary: "#111214"
  action-primary-hover: "#23262B"
  action-primary-active: "#090A0B"
  action-primary-fg: "#FFFFFF"
  accent-cobalt: "#2563EB"
  accent-cobalt-hover: "#1D4ED8"
  accent-cobalt-ink: "#1D4ED8"
  accent-cobalt-soft: "#EFF6FF"
  accent-cobalt-border: "#BFDBFE"
  verified-emerald: "#10B981"
  verified-emerald-ink: "#047857"
  verified-emerald-soft: "#ECFDF5"
  verified-emerald-border: "#A7F3D0"
  warning-amber: "#F59E0B"
  warning-amber-ink: "#B45309"
  warning-amber-soft: "#FFFBEB"
  warning-amber-border: "#FDE68A"
  critical-red: "#EF4444"
  critical-red-ink: "#B91C1C"
  critical-red-soft: "#FEF2F2"
  critical-red-border: "#FECACA"
  graph-replacement: "#4F46E5"
  graph-conflict: "#DC2626"
  graph-support: "#0D9488"
  border-subtle: "rgba(15, 23, 42, 0.055)"
  border: "rgba(15, 23, 42, 0.085)"
  border-strong: "rgba(15, 23, 42, 0.14)"
  border-control: "#858C9A"
  border-hover: "#666D7C"
  ink-primary: "#111214"
  ink-secondary: "#434852"
  ink-muted: "#5E6472"
  ink-subtle: "#707786"
  ink-placeholder: "#767D8C"
motion:
  ease-out: "cubic-bezier(0.23, 1, 0.32, 1)"
  ease-in-out: "cubic-bezier(0.77, 0, 0.175, 1)"
  ease-drawer: "cubic-bezier(0.32, 0.72, 0, 1)"
  press-duration: "160ms"
  tooltip-duration: "125ms"
  popover-duration: "160ms"
  modal-enter: "220ms"
  modal-exit: "160ms"
  drawer-enter: "260ms"
  drawer-exit: "200ms"
  toast-frequent: "240ms ease"
  toast-occasional: "400ms ease"
rounded:
  badge: "6px"
  control: "8px"
  overlay: "12px"
  canvas: "14px"
---

# OKF-KB 设计规范（双平面单侧栏 AI 知识工作台）

## 核心信息架构（双平面 · 单侧栏）

OKF-KB Web 控制台以 **Alabaster Studio & Obsidian Ink** 为视觉语言，遵循第一性原理将高频阅读推理与低频运维治理划分为两个清晰平面，彻底消除「双层左侧栏 + 多排横条子导航」的后台堆叠感：

1. **单一浮起画布（One Elevated Canvas）**：整个应用坐落在冷雪花石膏外壳（`#F4F5F7`）中，桌面端右侧以 `8px` 槽位托起一块带发丝环与柔和环境投影的纯白圆角主画布（`#FFFFFF`，`rounded-[14px]`）。画布内部保持扁平通透，用留白、排版层级与半透明发丝线组织信息，避免卡片套卡片。
2. **唯一 264px 上下文侧栏（Single Context-First Sidebar）**：
   - `App.tsx` 独占唯一左侧栏（桌面展开 `264px` / 收起 `60px` 图标栏；移动端 `< 860px` 为雪花石膏抽屉 `Sheet`）。`WikiView` 与 `ScenariosView` 不再渲染重复的桌面左侧目录栏，彻底取消 `KnowledgeModeBar` 嵌套切换条与主画布顶部冗余横排二级导航栏。
   - **单一套权限过滤导航模型**同时驱动展开态 `264px` 侧栏、收起态 `60px` 锚定 `Popover` 菜单与移动端 `Sheet`：
     - **知识平面（上半区，仅当真实库存在且 `canKbRead && !shellKbAccessDenied` 时启用）**：内置轻量筛选框，基于两套权威缓存查询（`kbScenariosQuery` 业务场景 + `kbPagesQuery` OKF 文档，树构建逻辑抽离至零 Zod 的 `apps/web/src/lib/kb-tree.ts` 供目录与 Wiki 上下篇共享），直接展示：
       - **业务场景**：按业务域分组（每个业务域同时提供展开/收起按钮与直达导航链接，保留草稿域发布、无效场景恢复与复核标识）。
       - **OKF 文档**：单个 `@ui-sdk/react/tree`（`mode="none"` + 真实链接，避免大库注册数百节点撑爆 WebMCP 100 节点快照上限），点击叶子通过显式 `goKb(kbId, "wiki", { page })` 跳转并保留未保存离开拦截。
       - **知识快捷入口**：标准问答（`/faq`）、全文检索（`/search`）、知识图谱（`/graph`）。
     - **运维与可信治理平面（下半区，WAI-ARIA Disclosure 折叠分组）**：保留完整有效权限映射（不因 `viewer` 隐藏合法只读入口，仅靠渐进式折叠降噪），在短屏下支持独立滚动：
       - **可信治理**（按授权项聚合待处理徽标，进入子路由时自动展开）：修订提案（`page:write`）、文档质量（`page:write || compile:run`）、知识需求、用户反馈（`page:write`），并内含语义化 `<nav aria-label="评测与验证">` 承载自查与漂移（`kb:read`）、评测与基准（`kb:read`）、核验台账。
       - **来源与接入**（进入子路由时自动展开）：同步连接（`sync:read`）、原始资料（`kb:read`）、编译任务（`kb:read`）、知识包管理（`page:write || kb:update`）、MCP 与 CLI、知识库设置（`kb:update`）。
     - **收起态 `60px` 完整可达性**：点击/Enter/Space 任一分组图标（知识目录、可信治理、来源与接入、工作区管理）打开锚定 `Popover` 列出全部授权子项，绝不在选中具体目标前擅自跳转，`Escape` 关闭并恢复焦点，保障 AI 抽屉自动折叠侧栏时所有子视图同样一步可达。
3. **工作区首页（Ask, Find & Resume 知识指挥台）**：
   - 取消首页顶部 45% 的巨型 CLI 代码横幅，让知识本身成为首屏主角：简洁工作区顶栏 + 右上角紧凑「接入新来源（CLI / MCP）」折叠开关（仅在授权加载成功且知识库列表为空时自动展开；非空时折叠指令但保留进行中/失败接入遥测提示）→ 居中统一「搜索文档或问 AI」入口（回车打开命中、点击「问 AI」移交当前输入至 AI 抽屉、`⌘K` 打开快速查找）→ 紧凑继续阅读与待办条 → 知识库空间网格。
4. **编辑级阅读纸面 + 嵌入式本地迷你图谱（`LocalMiniGraph`）**：
   - `WikiView` 取消重复的「OKF 文档」大页头，改用 44px 极简顶部上下文微栏（保留 `@container/navigation`、移动端菜单入口、面包屑、历史/核验/侧栏开关），让文档 `<h1>` 直出页面顶部。
   - `ScenariosView` 保留顶部 `@container/navigation` 及 `全量自查`/`变更影响`/`任务评测`/`核验台账` 动作条（保障 E2E 与 WebMCP），正文直接由场景 `<h1>` 领衔；当容器 `@container/scenes` 宽度 `< 780px` 且无显式 URL 选中时，始终在主区域渲染业务域与场景索引列表，彻底杜绝窄屏空白。
   - `LocalMiniGraph` 为纯展示型可访问 SVG 组件（最多展示 8 个去重一跳邻接节点 + `+N` 计数，独立按钮名 `打开完整业务图谱` / `打开知识图谱` 避免与 `变更影响` 撞名）：
     - `WikiView` 右侧检查器直接复用既有 `kbPageLinksQuery`（0 新增请求）；
     - `ScenariosView` 在宽屏轻侧栏/窄屏内联折叠区通过带根一跳查询（`rootId: scenario:<kbId>:<path>`, `depth: 1`, `direction: both`, `includeWorkspace: false`）渲染业务邻接图，并在场景变更后同步失效业务图谱缓存。
5. **外壳托管底部上下文提问胶囊（`FloatingAskDock`）**：
   - 作为主画布 flex 列底部托管槽位呈现（视觉呈居中磨砂悬浮胶囊，不与任何视图内部滚动条、分页器或页脚重叠）；在 `GraphView`、工作区首页、全屏 `/chat`、`/ask`、沉浸阅读、仅同步凭据或 AI 抽屉已打开时自动隐藏；移动端 `390px` 渲染紧凑唤起按钮避免双输入框争抢软键盘。
   - 单一草稿交接（经 `openAskDrawer` 预填并聚焦，不与 `askDraft` 双写竞争），完整复用 Gate 2 的抽屉状态机与焦点恢复。

## 色彩、对比度与排版

- **动作与语义严格解耦**：主操作曜石黑 `#111214`（悬停 `#23262B`、按下 `#090A0B`）；焦点环、Wiki 链接、行内证据引用与 AI 入口采用钴蓝 `#2563EB` / `#1D4ED8` / `#EFF6FF` / `#BFDBFE`；已核验与健康探针采用翡翠绿 `#10B981` / `#047857` / `#ECFDF5`。
- **控件非文本对比度**：交互控件边框统一 `#858C9A`（悬停 `#666D7C`），在纯白 `#FFFFFF`（3.38:1）与雪花石膏 `#F4F5F7`（3.10:1）上均满足 WCAG 1.4.11 >= 3:1。
- **图谱局部画布独立配色**：`GraphView` 保留独立浅/深画布切换与替代（`#4F46E5`）、冲突（`#DC2626`）、增强（`#0D9488`）语义色。
- **锁定排版字阶（全局严格统一）**：零外部 CDN 字体，系统优质中西文字体栈；中文标题统一 `tracking-normal`（仅纯拉丁徽标与等宽 KPI 指标使用微收字距），所有计数、表格与时间统一 `tabular-nums`：
  - **编辑级文档 / 场景主标题 `<h1>`**：`26px–28px`（窄屏 `24px`），`font-semibold`
  - **标准工作台页头 `<h1>` & 主从详情实体主标题**：`18px`（窄屏 `17px`），`font-semibold`
  - **区块 / 分节 / 空状态标题 `<h2>`**：全站统一锁定 **`15px`**（`font-semibold`），严禁出现 `13.5px` / `14.5px` / `15.5px` 等零散中间字阶
  - **正文与表格**：阅读正文 `15.5px`（行高 `1.76`），操作正文 `14px`，控件/导航/表格 `13px`，元数据/徽标/时间戳 `12px`

## 六大统一页面原型（Page Archetypes）

全站 26 个页面必须严格归属以下 6 种原型之一，共享同一页头、工具栏、边距与空状态语法：

| 原型                      | 覆盖页面                                                                                                                                                   | 统一结构与几何规范                                                                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. 知识指挥台**         | `/kbs`                                                                                                                                                     | `55px PageHeader` + 居中「搜问合一」Omni-Bar + 单行继续阅读/待办条 + 全宽 `LibraryMark` 知识库网格 + 折叠式「接入新来源」面板                                                                                         |
| **B. 编辑级阅读室**       | `/wiki`, `/scenarios`                                                                                                                                      | `44px` 极简上下文微栏（Wiki）或紧凑 `55px PageHeader`（Scenarios）+ `26–28px` `<h1>` + `68ch–780px` 稳定正文列 + 右侧 `LocalMiniGraph`/大纲/依据 + 底部 `FloatingAskDock`                                             |
| **C. 主从检视台**         | `/search`, `/audits`, `/evals`, `/ledgers`                                                                                                                 | `55px PageHeader` + 紧贴 `PageToolbar`（`bg-surface-subtle/50`）+ `bg-surface-subtle/40` 左侧列表轨（钴蓝左竖线选中态）+ 扁平发丝分隔右详情区（`18px` 实体标题、`15px` 分节标题）                                     |
| **D. 运维队列与表格**     | `/tasks`, `/governance/{members,api-keys,audit}`, `/platform/users`, `/review`, `/quality`, `/requests`, `/feedback`, `/faq`, `/sources`, `/jobs`, `/sync` | `55px PageHeader` + 紧贴 `PageToolbar` + 统一 `bg-surface-subtle/60` 表头与 `px-4 min-[860px]:px-6` 首尾列对齐 + 统一 `PageState` 空态（`44px` 图标瓷片 + `15px` 标题 + `13px` 引导 + 居中 `max-w-[600px]` CLI 卡片） |
| **E. 设置与开发者工作室** | `/governance/settings`, `/kbs/:kb/settings`, `/account`, `/system`, `/integrations`, `/exchange`                                                           | `55px PageHeader` + 居中 `PageSettingBody`（`max-w-[898px]`–`1180px`）+ `15px` `PageSettingSection` + 发丝分隔 `PageSettingRow` + 轻绯红危险操作区                                                                    |
| **F. 直操画布与全屏对话** | `/graph`, `/chat`, `/ask`                                                                                                                                  | `55px PageHeader` + 全幅画布或居中对话流 + 磨砂浮层 HUD/输入舱；不叠加底部 `FloatingAskDock`                                                                                                                          |

## 布局预算与 Emil 动效规范

- **停靠 AI 抽屉宽度预算（264px 侧栏 + 8px 右槽位 + 388px 抽屉 + 780px 最小阅读画布）**：
  - `< 1236px`：AI 抽屉始终以右侧浮层 `Sheet` 打开；
  - `1236px–1439px`：打开 AI 抽屉时通过瞬态 `askAutoCollapsed` 自动折叠侧栏至 `60px`（绝不覆盖 `localStorage` 中的 `userSidebarCollapsed` 偏好），并在 `200ms` 退场完成后恢复；
  - `>= 1440px`：保持 `264px` 展开侧栏并停靠 AI 抽屉。
- **Emil 频率闸门与硬规则**（零 `transition: all`、零 `ease-in`、零 `scale(0)`）：
  - `⌘K` 快速查找、`⌘I` 唤起 AI、命令面板键盘上下键（`[data-slot="command"][data-modality="keyboard"]`）：**0ms 瞬响**。
  - 紧凑控件按压反馈：`active:scale-[0.97]`（`160ms var(--ease-out)`，显式声明 `scale` 过渡属性）；全宽侧栏行、树行、表格行仅用底色反馈不缩放。
  - 浮层与抽屉：`Tooltip` `125ms`（`data-instant:duration-0`）、`Popover`/`Menu`/`Select` `160ms`（`origin-(--transform-origin)`）、`Dialog` `220ms/160ms`、指针触发停靠抽屉与 `Sheet`/`Drawer` 仅动画 `transform` + `opacity`（`260ms/200ms var(--ease-drawer)`，绝不动画 `width`）、原生 `TabsIndicator` `180ms var(--ease-in-out)`、`Toast` 常规 `240ms ease` / 异常 `400ms ease`。
  - 所有动效均附 `@media (prefers-reduced-motion: reduce)`（收敛为 `120ms ease` 纯透明度过渡并禁用旋转/位移动效），所有悬停抬升与显现均置于 `@media (hover: hover) and (pointer: fine)`。

## 架构守卫与可访问性 / WebMCP 契约

- `apps/web/src/styles.css` 第 1 行必须为 `@import "@ui-sdk/core/layer.css";`；零 Radix；首屏零 Zod；零死导出（`zero-dead-exports`）。
- 仅同步凭据（`canSyncRead && !canKbRead`）不得触发文档、场景、图谱或库内问答请求；权限撤销后必须同时阻断请求与缓存渲染。
- WebMCP 可发现性：操作/治理/工具导航项通过 `@ui-sdk/react` 原语（如 `Button render={<a href />}` 或 `TooltipTrigger`）注册真实链接，保留 `aria-current="page"`、`切换当前知识库`、`返回工作区知识库列表`、`nav[aria-label="评测与验证"]`、`data-agent-confirm`、`data-agent-secret` 与 `data-agent-hidden`。
