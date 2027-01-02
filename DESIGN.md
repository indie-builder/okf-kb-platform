---
name: OKF-KB Platform Design System
description: "PayerMax Brand Theme（硬性约束）— Apple 极简美学 × Linear 交互效率的交付级企业知识库（Royal Blue #256FE8/#3782FF + Signal Emerald #00C352 + Cool Porcelain Sapphire #F2F5FA + Pure White #FFFFFF）、Inter / Noto Sans SC / JetBrains Mono 与锁定 5 阶排版字阶。"
colors:
  shell: "#F2F5FA"
  canvas: "#FFFFFF"
  surface-subtle: "#F7F9FC"
  surface-muted: "#EDF2F9"
  surface-hover: "rgba(37, 111, 232, 0.055)"
  surface-active: "rgba(37, 111, 232, 0.095)"
  action-primary: "#256FE8"
  action-primary-hover: "#1B5FD6"
  action-primary-active: "#174EB5"
  action-primary-fg: "#FFFFFF"
  ui-accent: "#EAF2FF"
  ui-accent-ink: "#1A56C4"
  ui-accent-border: "rgba(37, 111, 232, 0.22)"
  brand-royal-blue: "#3782FF"
  brand-royal-blue-hover: "#1B5FD6"
  brand-royal-blue-ink: "#1A56C4"
  brand-royal-blue-soft: "#EAF2FF"
  brand-royal-blue-border: "rgba(37, 111, 232, 0.24)"
  brand-signal-emerald: "#00C352"
  brand-signal-emerald-ink: "#007A33"
  brand-signal-emerald-soft: "#EAFBF1"
  brand-signal-emerald-border: "rgba(0, 195, 82, 0.24)"
  warning-amber: "#F59E0B"
  warning-amber-ink: "#A15C07"
  warning-amber-soft: "rgba(245, 158, 11, 0.09)"
  warning-amber-border: "rgba(245, 158, 11, 0.24)"
  critical-crimson: "#EF4444"
  critical-crimson-ink: "#C0221A"
  critical-crimson-soft: "rgba(239, 68, 68, 0.08)"
  critical-crimson-border: "rgba(239, 68, 68, 0.22)"
  graph-replacement: "#4F46E5"
  graph-conflict: "#DC2626"
  graph-support: "#0D9488"
  border-subtle: "rgba(15, 39, 92, 0.065)"
  border: "rgba(15, 39, 92, 0.095)"
  border-strong: "rgba(15, 39, 92, 0.16)"
  border-control: "rgba(15, 39, 92, 0.22)"
  border-hover: "rgba(37, 111, 232, 0.44)"
  ink-primary: "#0B1220"
  ink-secondary: "#374357"
  ink-muted: "#606D82"
  ink-subtle: "#6E7B91"
  ink-placeholder: "#6E7B91"
typography:
  sans: '"Inter", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
  scale: "28px / 18px / 15px / 13px / 12px"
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
  badge: "5px"
  control: "8px"
  overlay: "12px"
  canvas: "14px"
---

# OKF-KB 设计规范（企业知识库交付产品）

## 品牌主题色规范（硬性约束，受 `scripts/arch-guard.ts` 强制校验）

任何持续迭代、页面重构或微交互精修**严禁修改或洗白**以下 PayerMax 品牌主题色规范（由 `bun run guard` 的 `brand-theme-tokens` 规则在提交与构建阶段自动拦截）：

| 角色                             | CSS Token                                                                     | 锁定色值                                                            | 使用边界                                                                     |
| :------------------------------- | :---------------------------------------------------------------------------- | :------------------------------------------------------------------ | :--------------------------------------------------------------------------- |
| **品牌主色（Royal Blue）**       | `--primary` / `--primary-hover` / `--primary-active`                          | `#256FE8` / `#1B5FD6` / `#174EB5`                                   | 主行动按钮（CTA）、顶部激活标签下划线、文档大纲激活线、迷你图谱中心节点      |
| **品牌亮蓝与焦点环**             | `--brand-blue` / `--ring`                                                     | `#3782FF`                                                           | 键盘聚焦环、正文链接、混合库图标主渐变起点                                   |
| **品牌辅助色（Signal Emerald）** | `--ok-dot` / `--ok` / `--ok-bg`                                               | `#00C352` / `#007A33` / `#EAFBF1`                                   | 已核验状态点、品牌标识核验节点、代码库图标语义、图谱入链节点                 |
| **瓷蓝外壳与侧栏**               | `--background` / `--sidebar`                                                  | `#F2F5FA`                                                           | 全局外框与唯一侧边栏底色（同步锁定 `index.html` `theme-color` 为 `#F2F5FA`） |
| **纯白主画布与分层底**           | `--surface` / `--surface-subtle` / `--surface-muted`                          | `#FFFFFF` / `#F7F9FC` / `#EDF2F9`                                   | 浮动主画布、表头/分节底色、行内代码与轻控件底色                              |
| **皇家蓝轻柔选中态**             | `--accent` / `--accent-foreground` / `--sidebar-active` / `--sidebar-accent`  | `#EAF2FF` / `#1A56C4` / `rgba(37, 111, 232, 0.095)` / `#1A56C4`     | 侧栏与树节点选中态（无厚重白卡片阴影、无粗左边框）、工作区徽标               |
| **墨阶文字（WCAG AA）**          | `--text-primary` / `--text-secondary` / `--text-muted` / `--text-placeholder` | `#0B1220` / `#374357` / `#606D82` / `#6E7B91`                       | 全站正文、次级文本、辅助元信息与占位符                                       |
| **光学发丝边框**                 | `--border-subtle` / `--border` / `--border-control` / `--border-hover`        | `rgba(15,39,92,0.065)` / `0.095` / `0.22` / `rgba(37,111,232,0.44)` | 卡片分割、表单输入框描边（满足 WCAG 1.4.11）、悬停高亮                       |

- **品牌标识铁律**：`BrandEmblem` 与 `LibraryMark`（`apps/web/src/components/BrandEmblem.tsx`）必须采用**纯代码内联 SVG**实现（禁止 `<img` 替代），品牌标识保持皇家蓝渐变 `#3782FF → #1B5FD6` + 白色 `K` 图谱线条 + 信号绿 `#00C352` 节点。
- **严禁回退项**：禁止切回纯灰白/纯黑白主色；禁止在顶部重新添加 2px 彩虹渐变条；禁止给侧栏选中项套厚重白色卡片阴影；禁止使用 `Sparkles`、3D、粒子、视频或大幅滚动动画。

## PC 桌面端专属范围（移动端彻底废弃）

- **目标视口**：本产品仅面向 **PC 桌面端**交付（标准设计视口 `1440×900`，最小支持 `1280×800`）。
- **移动端废弃铁律**：彻底废弃手机/移动端适配，不再考虑窄屏折叠布局、汉堡菜单、移动端抽屉（Sheet）、`env(safe-area-inset-*)` 安全区补丁或触屏粗指针妥协。所有页面结构、导航密度、弹窗排布、表格列宽与键盘快捷键一律以 PC 桌面端最高效率与视觉完成度为唯一标准，迭代过程中逐步清理历史残留的移动端分支代码。

## 核心信息架构（双平面 · 单侧栏）

OKF-KB Web 控制台以 **PayerMax Brand Theme**（Royal Blue `#256FE8` / `#3782FF` + Signal Emerald `#00C352` + Sapphire Studio Shell `#EEF3FA`）为视觉语言，遵循第一性原理将高频阅读推理与低频运维治理划分为两个清晰平面，彻底消除「双层左侧栏 + 多排横条子导航」的后台堆叠感：

1. **单一浮起画布（One Elevated Canvas）**：整个应用坐落在冷蓝宝石工作室外壳（`#EEF3FA`）中，桌面端右侧以 `8px` 槽位托起一块带蓝宝石深蓝灰发丝环与柔和环境投影的纯白圆角主画布（`#FFFFFF`，`rounded-[14px]`）。画布内部保持扁平通透，用留白、排版层级与半透明发丝线组织信息，杜绝卡片套卡片（card-in-card cages）。
2. **唯一 264px 上下文侧栏（Single Context-First Sidebar）**：
   - `App.tsx` 独占唯一左侧栏（PC 桌面展开 `264px` / 收起 `60px` 图标栏；移动端已废弃）。`WikiView` 与 `ScenariosView` 不再渲染重复的桌面左侧目录栏，彻底取消 `KnowledgeModeBar` 嵌套切换条与主画布顶部冗余横排二级导航栏。
   - **单一套权限过滤导航模型**同时驱动展开态 `264px` 侧栏与收起态 `60px` 锚定 `Popover` 菜单：
     - **知识平面（上半区，仅当真实库存在且 `canKbRead && !shellKbAccessDenied` 时启用）**：内置轻量筛选框，基于两套权威缓存查询（`kbScenariosQuery` 业务场景 + `kbPagesQuery` OKF 文档，树构建逻辑抽离至零 Zod 的 `apps/web/src/lib/kb-tree.ts` 供目录与 Wiki 上下篇共享），直接展示：
       - **业务场景**：按业务域分组（每个业务域同时提供展开/收起按钮与直达导航链接，保留草稿域发布、无效场景恢复与复核标识）。
       - **OKF 文档**：单个 `@ui-sdk/react/tree`（`mode="none"` + 真实链接，避免大库注册数百节点撑爆 WebMCP 100 节点快照上限），点击叶子通过显式 `goKb(kbId, "wiki", { page })` 跳转并保留未保存离开拦截。
       - **知识快捷入口**：标准问答（`/faq`）、全文检索（`/search`）、知识图谱（`/graph`）。
     - **运维与可信治理平面（下半区，WAI-ARIA Disclosure 折叠分组）**：保留完整有效权限映射（不因 `viewer` 隐藏合法只读入口，仅靠渐进式折叠降噪），在短屏下支持独立滚动：
       - **可信治理**（按授权项聚合待处理徽标，进入子路由时自动展开）：修订提案（`page:write`）、文档质量（`page:write || compile:run`）、知识需求、用户反馈（`page:write`），并内含语义化 `<nav aria-label="评测与验证">` 承载自查与漂移（`kb:read`）、评测与基准（`kb:read`）、核验台账。
       - **来源与接入**（进入子路由时自动展开）：同步连接（`sync:read`）、原始资料（`kb:read`）、编译任务（`kb:read`）、知识包管理（`page:write || kb:update`）、MCP 与 CLI、知识库设置（`kb:update`）。
     - **收起态 `60px` 完整可达性**：点击/Enter/Space 任一分组图标（知识目录、可信治理、来源与接入、工作区管理）打开锚定 `Popover` 列出全部授权子项，绝不在选中具体目标前擅自跳转，`Escape` 关闭并恢复焦点，保障 AI 抽屉自动折叠侧栏时所有子视图同样一步可达。
3. **工作区首页（搜索、新建与待办）**：
   - 取消首页顶部巨型 CLI 代码横幅，让知识库成为首屏主角：简洁工作区顶栏 + 主按钮「新建知识库」与低调「开发者集成」入口 → 居中统一「搜索知识库、文档或业务场景」入口（回车打开命中、点击「知识问答」按需打开右侧抽屉、`⌘K` 打开快速查找）→ 紧凑继续阅读与待办条 → 知识库空间网格。
4. **编辑级阅读与在线创作 + 嵌入式本地迷你图谱（`LocalMiniGraph`）**：
   - `WikiView` 采用 44px 极简顶部上下文微栏（保留 `@container/navigation`、移动端菜单入口、面包屑、新建文档、在线编辑、历史回滚、核验与侧栏开关），让文档 `<h1>` 直出页面顶部。
   - `ScenariosView` 保留顶部 `@container/navigation` 及 `全量自查`/`变更影响`/`任务评测`/`核验台账` 动作条（保障 E2E 与 WebMCP），正文直接由场景 `<h1>` 领衔；当容器 `@container/scenes` 宽度 `< 780px` 且无显式 URL 选中时，始终在主区域渲染业务域与场景索引列表，彻底杜绝窄屏空白。
   - `LocalMiniGraph` 为纯展示型可访问 SVG 组件（最多展示 8 个去重一跳邻接节点 + `+N` 计数，独立按钮名 `打开完整业务图谱` / `打开知识图谱` 避免与 `变更影响` 撞名）：
     - `WikiView` 右侧检查器直接复用既有 `kbPageLinksQuery`（0 新增请求）；
     - `ScenariosView` 在宽屏轻侧栏/窄屏内联折叠区通过带根一跳查询（`rootId: scenario:<kbId>:<path>`, `depth: 1`, `direction: both`, `includeWorkspace: false`）渲染业务邻接图，并在场景变更后同步失效业务图谱缓存。
5. **三层交付信息架构与按需知识问答抽屉**：
   - 移除侧栏常驻服务探针、底部常驻悬浮 AI 条与左下角重复「问 AI」按钮；右侧「知识问答」抽屉仅在用户通过 `⌘K` 快速查找或首页搜索按需触发时展开，并完整复用抽屉状态机与焦点恢复。
   - 知识库管理态收敛为三组任务枢纽：「内容维护」（修订审批 / 知识需求 / 用户反馈 / 文档质量 / 知识巡检）、「资料与同步」（数据源连接 / 资料与文件 / 更新记录）与「设置与高级」（基础设置 / 开发者集成 / 知识包 / 效果评测 / 核验台账）。

## 色彩、去 AI 感工艺与排版

- **PayerMax 品牌色系与深蓝灰墨阶**：外框与侧栏统一采用 `#EEF3FA`（Sapphire Studio Shell），与纯白浮动主画布 `#FFFFFF` 形成克制而清晰的空间分层；主操作按钮与下划线指示器采用 PayerMax Royal Blue（`#256FE8`，悬停 `#1B5FD6`、按下 `#174EB5`），焦点环与光标锚定 `#3782FF`；交互高亮与选中态采用柔和蓝宝石底色（`--accent: #EAF2FF`、`--accent-foreground: #1A56C4`、`--accent-border: rgba(37, 111, 232, 0.24)`）；文字与标题采用深午夜板岩墨色（`#0F172A` / `#334155` / `#5B677A` / `#7B879B` / `#8A96AA`）；品牌标识（`okf-kb.svg`）采用 `#3782FF` → `#1B5FD6` 皇家蓝渐变底块配合白色图谱 K 字形与 Signal Emerald `#00C352` 已核验节点；语义状态色使用 `#007A33` / `#00C352` / `#EAFBF1`（已核验）、`#9A5200` / `#F59E0B` / `#FFF8EB`（警告）、`#B42318` / `#E53935` / `#FEF3F2`（异常）。
- **蓝宝石半透明光学发丝线与柔光聚焦环**：交互控件与表单边框统一采用深蓝灰半透明发丝线 `rgba(15, 39, 92, 0.16)`（悬停 `rgba(37, 111, 232, 0.42)`），替代生硬的实心 `#858C9A` 线框；焦点态采用 `--ring`（`#3782FF`）边线配合 `0 0 0 3px rgba(55, 130, 255, 0.16)` 柔光环，阴影全部基于 `rgba(15, 39, 92, ...)` 与悬停态 `rgba(37, 111, 232, ...)`。
- **去 AI 感工艺铁律**：
  - 零 `Sparkles`（`✨`）等 AI 套路图标装饰；
  - 零彩色 iOS App Icon 贴纸式装饰方块，知识库与导航图标保持克制；
  - 零卡片套卡片（card-in-card cages），优先使用留白与单条发丝线分隔；
  - `/graph` 知识图谱默认采用与 `#EEF3FA` 外壳协调的**浅色工作室画布（Light Studio）**，同时保留深/浅切换；
  - 状态监控与运维明细优先采用**统一发丝分隔列表行（Unified List Rows）**，拒绝 SaaS 仪表盘式卡片堆叠（card soup）。
- **图谱局部画布独立配色**：`GraphView` 默认浅色工作室画布并保留独立浅/深切换，语义边色为替代（`#4F46E5`）、冲突（`#DC2626`）、增强（`#0D9488`）。
- **统一字体栈与锁定 5 阶排版字阶（`28px / 18px / 15px / 13px / 12px`）**：在 `apps/web/index.html` 加载 Google Fonts **Inter（400/500/600/700）**、**Noto Sans SC（400/500/600/700）** 与 **JetBrains Mono（400/500/600）**；`body` 开启 `font-optical-sizing: auto` 与 `font-feature-settings: "cv02", "cv03", "cv04", "cv11"`；所有计数、表格与时间统一 `tabular-nums`。PC 桌面端严格锁定 5 阶字号，严禁引入 `10.5px`、`11px`、`11.5px`、`12.5px`、`13.5px`、`14px`、`14.5px`、`15.5px`、`16px`、`17px`、`19px` 等零散字阶：
  - **`28px`**：编辑级文档 / 场景主标题 `<h1>` 与 `.md-prose h1`（`font-bold` / `tracking-[-0.025em]`）
  - **`18px`**：标准工作台页头 `<h1>`、主从详情实体主标题与 `.md-prose h2`（`font-semibold` / `tracking-[-0.015em]`）
  - **`15px`**：区块 / 分节 / 空状态标题 `<h2>`、`.md-prose h3` 及编辑级阅读正文（`line-height: 1.72`）
  - **`13px`**：默认 UI 字阶（`body`、控件、导航、表格、操作文案、`.md-prose` 行内代码与紧凑 Markdown 正文）
  - **`12px`**：元数据、徽标（`Badge`）、时间戳与微标签

## 六大统一页面原型（Page Archetypes）

全站 26 个页面必须严格归属以下 6 种原型之一，共享同一页头、工具栏、边距与空状态语法：

| 原型                      | 覆盖页面                                                                                                                                                   | 统一结构与几何规范                                                                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. 知识指挥台**         | `/kbs`                                                                                                                                                     | `55px PageHeader` + 居中搜索与按需问答入口 + 单行继续阅读/待办条 + 全宽 `LibraryMark` 知识库网格 + 「新建知识库」主流程                                                                                  |
| **B. 编辑级阅读室**       | `/wiki`, `/scenarios`                                                                                                                                      | `44px` 极简上下文微栏（Wiki）或紧凑 `55px PageHeader`（Scenarios）+ `28px` `<h1>` + `68ch–780px` 稳定正文列（`15px` 行高 `1.72`）+ 在线 Markdown 编辑与右侧 `LocalMiniGraph`/大纲/依据                   |
| **C. 主从检视台**         | `/search`, `/audits`, `/evals`, `/ledgers`                                                                                                                 | `55px PageHeader` + 紧贴 `PageToolbar`（`bg-surface-subtle/50`）+ `bg-surface-subtle/40` 左侧列表轨（墨色左竖线选中态）+ 扁平发丝分隔右详情区（`18px` 实体标题、`15px` 分节标题）                        |
| **D. 运维队列与表格**     | `/tasks`, `/governance/{members,api-keys,audit}`, `/platform/users`, `/review`, `/quality`, `/requests`, `/feedback`, `/faq`, `/sources`, `/jobs`, `/sync` | `55px PageHeader` + 紧贴 `PageToolbar` + 统一 `bg-surface-subtle/60` 表头与 `px-4 min-[860px]:px-6` 首尾列对齐 + 统一 `PageState` 空态（`44px` 图标瓷片 + `15px` 标题 + `13px` 引导与直接创建/上传操作） |
| **E. 设置与开发者工作室** | `/governance/settings`, `/kbs/:kb/settings`, `/account`, `/system`, `/integrations`, `/exchange`                                                           | `55px PageHeader` + 居中 `PageSettingBody`（`max-w-[898px]`–`1180px`）+ `15px` `PageSettingSection` + 发丝分隔 `PageSettingRow` + 轻绯红危险操作区                                                       |
| **F. 直操画布与全屏对话** | `/graph`, `/chat`, `/ask`                                                                                                                                  | `55px PageHeader` + 全幅画布或居中对话流 + 磨砂浮层 HUD/输入舱                                                                                                                                           |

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
