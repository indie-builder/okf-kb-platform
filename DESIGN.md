---
name: OKF-KB Platform Design System
description: "纯浅色 Linear 风格 + PayerMax 品牌配色（#3782FF / #00C352 / #0F0F10），下钻式二级左侧栏、@ui-sdk/react 与 Tailwind CSS v4。"
colors:
  brand-blue: "#3782FF"
  primary: "#256FE8"
  primary-hover: "#1B5FD6"
  primary-active: "#174EB5"
  brand-blue-ink: "#1D63DF"
  brand-blue-soft: "#EEF4FF"
  brand-blue-border: "#C9DDFE"
  verified-emerald: "#00C352"
  verified-emerald-ink: "#007A33"
  verified-emerald-soft: "#ECFDF3"
  verified-emerald-border: "#A7F3C4"
  warning-amber: "#F59E0B"
  warning-amber-ink: "#9A4A00"
  warning-amber-soft: "#FFF7E6"
  warning-amber-border: "#FCD99B"
  critical-red: "#D92D20"
  critical-red-ink: "#B42318"
  critical-red-soft: "#FEF3F2"
  critical-red-border: "#FECDCA"
  graph-replacement: "#4F46E5"
  graph-conflict: "#DC2626"
  graph-support: "#0D9488"
  sidebar: "#F7F8FA"
  sidebar-elevated: "#FFFFFF"
  sidebar-hover: "#ECEEF2"
  sidebar-active: "#EEF4FF"
  sidebar-active-border: "#C9DDFE"
  sidebar-border: "#E4E6EB"
  sidebar-border-strong: "#D3D7DF"
  canvas-white: "#FFFFFF"
  surface-subtle: "#FAFBFD"
  surface-muted: "#F7F8FA"
  surface-secondary: "#F2F4F7"
  surface-hover: "#ECEEF2"
  surface-active: "#E4E7EE"
  hairline-border: "#ECEEF2"
  divider-border: "#E4E6EB"
  border-strong: "#C8CDD8"
  border-control: "#858C9A"
  border-hover: "#6C7382"
  ink-primary: "#0F0F10"
  ink-secondary: "#474B54"
  ink-muted: "#5C626E"
  ink-placeholder: "#666B76"
  ink-on-primary: "#FFFFFF"
typography:
  doc-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  section-heading:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  page-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.015em"
  section-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.015em"
  card-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.01em"
  body-read:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.72
  body-operate:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  ui-control:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.4
  mono-data:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, monospace"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.5
    fontFeature: "tnum"
rounded:
  badge: "5px"
  control: "6px"
  overlay: "10px"
  card: "10px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "28px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.ink-on-primary}"
    typography: "{typography.ui-control}"
    rounded: "{rounded.control}"
    padding: "8px 14px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-primary-active:
    backgroundColor: "{colors.primary-active}"
  button-outline:
    backgroundColor: "{colors.canvas-white}"
    borderColor: "{colors.border-control}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.ui-control}"
    rounded: "{rounded.control}"
    padding: "6px 10px"
    height: "32px"
  card-primary:
    backgroundColor: "{colors.canvas-white}"
    borderColor: "{colors.divider-border}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.card}"
    padding: "20px"
  input-default:
    backgroundColor: "{colors.canvas-white}"
    borderColor: "{colors.border-control}"
    textColor: "{colors.ink-primary}"
    placeholderColor: "{colors.ink-placeholder}"
    typography: "{typography.ui-control}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
    height: "32px"
  badge-verified:
    backgroundColor: "{colors.verified-emerald-soft}"
    borderColor: "{colors.verified-emerald-border}"
    textColor: "{colors.verified-emerald-ink}"
    rounded: "{rounded.badge}"
    padding: "2px 8px"
---

# OKF-KB 设计规范

## 使用场景

OKF-KB 以工作区组织团队和权限，以知识库组织同步、编译、阅读和复核。外围接入、建库、资料上传、编译触发与 OKF/场景/评测集编纂优先通过 CLI 与 MCP 完成；Web 控制台保持轻量，聚焦只读文档与业务场景阅读、原文证据抽屉、同步/资料/编译遥测、治理审批（提案、自查、核验台账、知识需求、反馈、FAQ、人工核验）与快速评测/定向复跑。用户先看到所在团队、外围自动同步引导、可查阅的内容和有权处理的工作。MCP 与 CLI 是工作区和单库的常用入口，问答与阅读、检索并列。

操作页面使用可扫读的行、表格和任务记录。阅读页面保留安静的正文区，目录、原文和证据按需展开。系统状态通过文字、图标和颜色共同表达。品牌蓝用于可操作内容与键盘焦点，绿色用于成功或健康状态，琥珀色和红色分别提示需要关注或已失败的操作。

## 色彩与层级

- 界面采用纯浅色 Linear 视觉层级：左侧栏使用冷灰白（Alabaster）`#F7F8FA`，主内容画布使用纯白 `#FFFFFF`，工具栏与表头等次级表面使用 `#FAFBFD`，区块之间以 1px 细边线分隔（主分隔线 `#E4E6EB`，列表与内部分隔线 `#ECEEF2`）。侧栏导航悬停底色 `#ECEEF2`，当前选中项使用 `#EEF4FF` 底色、1px `#C9DDFE` 内描边、`#1D63DF` 图标与 `#0F0F10` 文字。
- 品牌与语义色延续 PayerMax 配色体系：品牌钴蓝 `#3782FF` 用于键盘焦点环与强调态，主操作按钮使用 `#256FE8`（悬停 `#1B5FD6`、按下 `#174EB5`），链接与激活态文字使用 `#1D63DF`；翡翠绿 `#00C352`（状态点）配 `#007A33` 文字与 `#ECFDF3` 底色表示就绪、健康或已核验；琥珀色（`#F59E0B` / `#9A4A00` / `#FFF7E6`）和红色（`#D92D20` / `#B42318` / `#FEF3F2`）分别表达待处理与异常状态，并始终配合文字或图标显示。
- 文字层级以曜石黑 `#0F0F10` 为主，次级正文用 `#474B54`，辅助说明与元数据用 `#5C626E`，占位符用 `#666B76`。输入框、选择器、复选框、开关与描边按钮等交互控件边框统一使用 `border-control`（`#858C9A`，悬停 `#6C7382` / `#5C626E`），在 `#FFFFFF` 上对比度 3.38:1、在 `#F7F8FA` 上对比度 3.18:1，全浅色表面均满足 WCAG 1.4.11 非文本对比度 >= 3:1 要求；数量徽标使用等宽数字，待处理项使用琥珀色徽标。
- 提交失败时在操作旁保留原因、输入及重试入口；权限不足、尚无内容、找不到记录与临时不可用分别提供对应的下一步。
- 全局固定为纯浅色模式（`:root` 与 `html` 声明 `color-scheme: light`，Tailwind `dark` 变体限定 `[data-theme="dark"]` 以隔离操作系统深色偏好）。唯一例外是知识图谱（`GraphView`）提供局部画布明暗切换（`#FAFBFD` / `#0F0F10`），图谱节点与关系配色独立于应用外框。

## 字体与字号

界面与正文跟随 `styles.css` 的系统字体栈，优先使用系统中西文字体，不依赖下载字体。文件路径、代码、版本号、时间和请求 ID 使用系统等宽字体，数值列使用等宽数字。

- 文章标题 28px，窄屏 24px。阅读正文 15px，行高 1.72。
- `PageHeader` 页头标题与设置分节标题为 15px（`font-semibold`，字距 `-0.015em`），内容区标题（Markdown `h1`/`h2`）为 18–20px，侧栏切换器标题 13.5px，操作正文 14px。
- 控件、侧栏导航与表格以 13px 为主，辅助信息、徽标与时间戳为 11.5–12px。状态文字与色点并列。
- 图谱以靛色（`#4F46E5`）、红色（`#DC2626`）和青色（`#0D9488`）分别表示替代、冲突和增强（印证/扩展/补充）关系，筛选与详情同时显示文字。

## 页面布局

### 工作区与知识库

- 左侧栏采用 Linear 风格下钻式二级面板（共 5 个面板状态），同一时刻只展示当前上下文层级，切换时提供轻量的横向入场动效（150ms `ease-out`，在 `prefers-reduced-motion` 下关闭）：
  - **工作区主菜单**：顶部展示工作区切换器（标出当前团队与成员角色）与 `快速查找`（`⌘ K` / `Ctrl K`）；主导航含 `工作台`（知识库列表与工作区待办，带待处理数徽标）和 `跨库问答`；分隔线下为 `MCP 与 CLI`、下钻入口 `工作区管理`（带右箭头），以及按权限展示的 `系统监控` 与 `平台用户`。
  - **工作区管理**：顶部显示 `← 返回工作区` 返回栏与当前工作区名称，按权限列出 `成员与权限`、`API 密钥`、`审计日志`、`工作区设置`。
  - **知识库主菜单**：顶部显示 `← 返回工作区知识库列表` 返回栏、知识库切换器（带 `LibraryMark` 与库类型）及 `快速查找`；主导航含 `业务场景`、`Wiki`、`图谱`，以及两个带右箭头的下钻入口 `接入与编译`（编译运行时显示状态指示）与 `治理`（汇总待处理数徽标）；分隔线下为紧凑工具区 `库内问答`、`全文检索`、`MCP 与 CLI` 及按权限展示的 `知识库设置`。
  - **接入与编译**：顶部显示 `← <知识库名>` 下钻返回栏与运行中编译徽标，以只读遥测与预览为主，按权限列出 `同步连接`、`原始资料`、`编译任务`、`知识包管理`（接入配置、上传、编译触发与导入引导至 CLI / MCP）。
  - **治理**：顶部显示 `← <知识库名>` 下钻返回栏与待处理总数徽标，按权限列出 `修订提案`、`自查与漂移`、`评测与基准`、`核验台账`、`知识需求`、`用户反馈`、`标准问答`、`文档质量`。
- 桌面端（`>= 860px`）左侧栏展开宽 224px，可收起为 64px 图标栏；收起态完整保留同一 5 面板下钻结构（`← 返回`、切换器、快速查找、主/次图标项、待处理圆点提示与 Tooltip）。移动端（`< 860px`）通过左滑抽屉（`Sheet`）复用同一展开态面板，沉浸阅读时隐藏外框。
- 首页工作台以「外围自动同步接入」CLI/MCP 引导（支持 GitHub 与 `web-crawl` 等连接器及近期接入进度）、知识库列表、跨库搜索和工作区待办为主，可按文档库、代码库、混合库筛选。点击正文命中进入指定库和章节，返回后可继续阅读，个人需求进度跟随对应库显示。导航与操作按钮均由有效权限决定。
- 账号与会话菜单及服务连接状态入口（`ConnectionPopover`）固定在侧栏底部。路由清单和旧链接兼容方式见 [PRODUCT.md](PRODUCT.md)。

### 内容区

- `PageShell` 填满可用高度。`PageHeader` 为单行顶栏（桌面最小高度 52px，手机最小高度 48px），不再承载冗余的水平二级导航条，仅保留标题、可选图标/计数/元数据与一组页面操作。`PageToolbar` 最小高度 46px（`#FAFBFD` 底色配 1px `#ECEEF2` 底边线），承载搜索、筛选和批量动作，窄屏允许换行并保留主要操作。
- 资料列表展示来源、规模、关联 OKF、状态和更新时间。原文抽屉默认显示保存的文本，另有段落检索。脚注定位到引用行。知识包中的原始 Markdown 保持只读。
- 同步连接、编译任务、文档质量、修订提案、知识需求、用户反馈与标准问答通过左侧栏下钻面板分别呈现。工作区待办直接进入对应处理页面。空状态提供与角色和当前数据匹配的下一步。
- OKF 阅读使用目录、正文、依据三栏。正文宽度上限 74ch。按导航以外的可用宽度布局。低于 1080px 时，目录和正文优先显示，依据通过抽屉打开。低于 780px 时，目录也可从页头打开。检索和图谱按「选中结果 → 查看依据 → 打开正文」组织。问答先展示所选范围与可用内容。
- 设置和接入使用居中的双列行，窄屏变成单列。接入范围、客户端、工具集和授权方式分别选择。示例隐藏密钥，连通性结果标明使用的身份。试查使用真实检索接口。签发时先选用途再选库，查看角色和有效范围后生成。成员、密钥和审计列表在窄容器内逐条列出字段和值。
- 样式与交互优先使用 `apps/web/src/components/ui` 现有组件。页面间距以 4px 为基准，常用控件间隔 8px，段落间距 16–24px，区域用 1px 细分隔线和留白区分。

## 图形与控件

- `apps/web/public/okf-kb.svg` 的分支标志用于浏览器标签、工作区和登录页。`LibraryMark` 在知识库网格、列表和切换器中复用。文档库为蓝色正文线（`#256FE8`），代码库为翡翠绿尖括号（`#009A48`），混合库为靛紫色叠页（`#5E6AD2`）。图形旁显示名称和类型。
- 图标使用 `lucide-react`，默认描边 1.65。徽标圆角 5px，按钮（含默认尺寸）、输入框与导航项圆角统一为 6px，卡片与浮层圆角 10px（弹窗 12px）。库条目采用 1px 细边线，指针经过时略微加强轮廓。弹窗、菜单、抽屉使用浮层阴影。
- 首屏保留一个明确的主操作。先呈现当前范围与状态，再提供后续操作。删除、移交、覆盖和撤销凭据要显示具体对象及后果。

### 组件与交互

- `apps/web/src/styles.css` 首行导入 `@ui-sdk/core/layer.css`，随后导入 Tailwind，并将 `dark` 变体限定为 `[data-theme="dark"]`。`components/ui` 复用 `@ui-sdk/react` 的组件入口，使用 `data-*` 状态样式和 `render` 插槽。下拉菜单与选择器默认不锁住主页面，确认框才需要阻止背景交互。
- 输入组由最外层绘制焦点和边框。选项名只写值，范围解释放在控件附近。错误保留用户输入并让用户在原处重试。确认删除、移交或吊销时写明对象、影响和可恢复性。
- 列表以内容和状态为主，行内保留常用动作，次要操作放到更多菜单。卡片模式默认在列表模式之前。查询、筛选和分页在同一工具区，明确当前数量和范围。没有命中与加载失败分别提供调整范围和重试入口。
- 同步连接、原始资料与编译任务在 Web 端呈现只读遥测状态、同步范围摘要、运行日志抽屉与 CLI/MCP 接入示例（不内嵌连接配置向导、文件上传表单或手动编译表单），便于集中排查异常并由 CLI/MCP 执行变更。
- 评测与基准在 Web 端聚焦「快速评测与已保存评测集」操作条、四层路由历史与交付基准三臂 7 阶段轨迹及受影响任务定向复跑；自定义用例与 JSON 评测集维护通过 CLI/MCP 完成。
- 业务场景与 OKF 文档在 Web 端保持专注阅读器、历史只读对比、原文证据弹窗与人工核验确认，不内嵌浏览器端文档/场景编辑器；旧版 `edit=1` 场景链接自动规范化为阅读器 URL。
- 站内问答沿用 `@ai-sdk/react` 的 `useChat` 与 `components/ai-elements`，优先展示当前库范围和可追溯的回答。长来源路径放在证据面板里，原文引用可以回到对应文档。

### 图谱和触控

- 图谱使用 Canvas 2D。力导向布局趋稳后停止逐帧更新。标签按可用空间避让其他标签和节点，点标题与点节点使用同一详情。窄屏用类型选择器和列表抽屉，保留不依赖画布操作的查询路径。
- 手机的页签、菜单、按钮和筛选项有独立触控区域。开关与复选框保留紧凑外观，并扩大触控区域。控件名称来自可见标签或 `aria-label`。键盘焦点始终可辨认。尊重 `prefers-reduced-motion`。
- 状态过渡只作用于颜色、透明度、边框、阴影和位移等实际变化的属性。避免大面积渐变、装饰数字、嵌套卡片和遮挡阅读的悬浮提示。

### 权限与隐私

- 导航依据当前工作区有效权限生成，深链接由服务端授权。操作按钮与输入使用同一套角色和权限定义。只读成员可以提交知识需求，不能发布回复。
- `apps/web/src/lib/agent.ts` 注册浏览器交互工具。凭据输入使用 `data-agent-secret`，一次性密钥使用 `data-agent-hidden`。高影响操作通过 `AlertDialog` 二次确认，确认按钮的 `data-agent-confirm` 描述真实后果。
- 账号维度的本机偏好与服务端数据分开。继续阅读只保留本次打开的上一份文档，不建立长期阅读记录。知识需求只在用户明确提交后写入。
