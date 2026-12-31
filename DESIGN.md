---
name: OKF-KB Platform Design System
description: 面向多团队的知识库平台，采用深色导航、白色阅读区、@ui-sdk/react 与 Tailwind CSS v4。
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
  graph-replacement: "#4F46E5"
  graph-conflict: "#DC2626"
  graph-support: "#0D9488"
  navigation: "#182436"
  navigation-hover: "#24354C"
  navigation-active: "#2B456B"
  navigation-divider: "#2D3C51"
  navigation-label: "#C5D1E2"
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
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.35
  section-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Source Han Sans SC, Helvetica Neue, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.4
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
  badge: "8px"
  control: "10px"
  overlay: "12px"
  card: "12px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "28px"
components:
  button-primary:
    backgroundColor: "{colors.brand-blue-ink}"
    textColor: "{colors.dark-ink-primary}"
    typography: "{typography.ui-control}"
    rounded: "{rounded.control}"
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

# OKF-KB 设计规范

## 使用场景

OKF-KB 以工作区组织团队和权限，以知识库组织同步、编译、阅读和复核。用户先看到所在团队、可查阅的内容和有权处理的工作。MCP 与 CLI 是工作区和单库的常用入口，问答与阅读、检索并列。

操作页面使用可扫读的行、表格和任务记录。阅读页面保留安静的正文区，目录、原文和证据按需展开。系统状态通过文字、图标和颜色共同表达。品牌蓝用于可操作内容与键盘焦点，绿色用于成功或健康状态，琥珀色和红色分别提示需要关注或已失败的操作。

## 色彩与层级

- 深蓝灰导航使用 `#182436`，组标题 `#9CACC2`，正文 `#C5D1E2`。指针经过时用 `#24354C`，当前位置用 `#2B456B` 底色、白色标题和浅蓝图标。数量使用等宽数字，待处理项使用琥珀色。
- 内容区以白底、`#17212F` 标题和 `#4B5563` 正文为主。分隔线用 `#E5EAF0`，搜索栏和表头用 `#F8FAFC`。交互链接与主按钮使用 `#1B5FD6`，选中条目使用 `#E6F0FF`。
- 就绪、异常、需处理分别用绿色、红色、琥珀色配文字。提交失败时在操作旁保留原因、输入及重试入口。权限不足、尚无内容、找不到记录与临时不可用分别提供对应的下一步。
- 代码高亮和图谱深色模式独立于侧栏。图谱中的节点类型与知识库类型分别着色。

## 字体与字号

界面与正文跟随 `styles.css` 的系统字体栈，优先使用系统中西文字体，不依赖下载字体。文件路径、代码、版本号、时间和请求 ID 使用系统等宽字体，数值列使用等宽数字。

- 文章标题 28px，窄屏 24px。阅读正文 15px，行高 1.72。
- 桌面页头 18px，手机页头和知识库名称 16px，内容标题 18–20px，列表标题 15px。操作正文 14px。
- 控件与表格以 13px 为主，辅助信息与时间戳 12px。状态文字与色点并列。
- 图谱以靛色、红色和青色分别表示替代、冲突和相互支持的关系，筛选与详情同时显示文字。

## 页面布局

### 工作区与知识库

- 桌面导航宽 224px，可收为 64px 图标栏。两种形态均能搜索并切换工作区或知识库。手机通过页头菜单打开同一套导航，沉浸阅读时隐藏外框。
- 工作区切换器标出当前团队和成员角色。首页以知识库列表、跨库搜索和工作区待办为主，可按文档库、代码库、混合库筛选。点击正文命中进入指定库和章节。返回后可继续阅读，个人需求进度跟随对应库显示。MCP 与 CLI、跨库问答、管理员操作各有固定入口。
- 单库顶部标明所属工作区和当前库，切换器显示库类型。侧栏按「查阅知识」「资料与编译」「内容维护」分组。页头显示本组的二级入口。MCP 与 CLI、库内问答和知识库设置各有独立入口。读者在「查阅知识」下看原文和自己的需求，编辑者在「内容维护」下处理全库需求。导航和按钮都由有效权限决定。
- 账号与会话位于底部。连接状态保留一个入口，系统与监控按权限展示。路由清单和旧链接兼容方式见 [PRODUCT.md](PRODUCT.md)。

### 内容区

- `PageShell` 填满可用高度。`PageHeader` 桌面最小高度 62px，手机最小高度 52px，保留标题、可选范围和一组操作。`PageToolbar` 最小高度 54px，承载搜索、筛选和批量动作。窄屏允许换行，保留主要操作。
- 资料列表展示来源、规模、关联 OKF、状态和更新时间。原文抽屉默认显示保存的文本，另有段落检索。脚注定位到引用行。知识包中的原始 Markdown 保持只读。
- 同步连接、编译任务、文档质量、修订提案、知识需求、用户反馈与标准问答分开呈现。工作区待办直接进入对应处理页面。空状态提供与角色和当前数据匹配的下一步。
- OKF 阅读使用目录、正文、依据三栏。正文宽度上限 74ch。按导航以外的可用宽度布局。低于 1080px 时，目录和正文优先显示，依据通过抽屉打开。低于 780px 时，目录也可从页头打开。检索和图谱按「选中结果 → 查看依据 → 打开正文」组织。问答先展示所选范围与可用内容。
- 设置和接入使用居中的双列行，窄屏变成单列。接入范围、客户端、工具集和授权方式分别选择。示例隐藏密钥，连通性结果标明使用的身份。试查使用真实检索接口。签发时先选用途再选库，查看角色和有效范围后生成。成员、密钥和审计列表在窄容器内逐条列出字段和值。
- 样式与交互优先使用 `apps/web/src/components/ui` 现有组件。页面间距以 4px 为基准，常用控件间隔 8px，段落间距 16–24px，区域用细分隔线和留白区分。

## 图形与控件

- `apps/web/public/okf-kb.svg` 的分支标志用于浏览器标签、工作区和登录页。`LibraryMark` 在知识库网格、列表和切换器中复用。文档库为蓝色正文线，代码库为青绿色尖括号，混合库为紫色叠页。图形旁显示名称和类型。
- 图标使用 `lucide-react`，默认描边 1.65。按钮和输入框的圆角为 8–10px。库条目采用整面细边线，指针经过时略微加强轮廓。弹窗、菜单、抽屉使用浮层阴影。
- 首屏保留一个明确的主操作。先呈现当前范围与状态，再提供后续操作。删除、移交、覆盖和撤销凭据要显示具体对象及后果。

### 组件与交互

- `apps/web/src/styles.css` 首行导入 `@ui-sdk/core/layer.css`，随后导入 Tailwind。`components/ui` 复用 `@ui-sdk/react` 的组件入口，使用 `data-*` 状态样式和 `render` 插槽。下拉菜单与选择器默认不锁住主页面，确认框才需要阻止背景交互。
- 输入组由最外层绘制焦点和边框。选项名只写值，范围解释放在控件附近。错误保留用户输入并让用户在原处重试。确认删除、移交或吊销时写明对象、影响和可恢复性。
- 列表以内容和状态为主，行内保留常用动作，次要操作放到更多菜单。卡片模式默认在列表模式之前。查询、筛选和分页在同一工具区，明确当前数量和范围。没有命中与加载失败分别提供调整范围和重试入口。
- 同步连接先识别平台和凭据，再选择范围、方式和计划。能浏览的空间、分支或目录优先用选择器。单次全量操作说明删除策略和是否自动编译。
- 站内问答沿用 `@ai-sdk/react` 的 `useChat` 与 `components/ai-elements`，优先展示当前库范围和可追溯的回答。长来源路径放在证据面板里，原文引用可以回到对应文档。

### 图谱和触控

- 图谱使用 Canvas 2D。力导向布局趋稳后停止逐帧更新。标签按可用空间避让其他标签和节点，点标题与点节点使用同一详情。窄屏用类型选择器和列表抽屉，保留不依赖画布操作的查询路径。
- 手机的页签、菜单、按钮和筛选项有独立触控区域。开关与复选框保留紧凑外观，并扩大触控区域。控件名称来自可见标签或 `aria-label`。键盘焦点始终可辨认。尊重 `prefers-reduced-motion`。
- 状态过渡只作用于颜色、透明度、边框、阴影和位移等实际变化的属性。避免大面积渐变、装饰数字、嵌套卡片和遮挡阅读的悬浮提示。

### 权限与隐私

- 导航依据当前工作区有效权限生成，深链接由服务端授权。操作按钮与输入使用同一套角色和权限定义。只读成员可以提交知识需求，不能发布回复。
- `apps/web/src/lib/agent.ts` 注册浏览器交互工具。凭据输入使用 `data-agent-secret`，一次性密钥使用 `data-agent-hidden`。高影响操作通过 `AlertDialog` 二次确认，确认按钮的 `data-agent-confirm` 描述真实后果。
- 账号维度的本机偏好与服务端数据分开。继续阅读只保留本次打开的上一份文档，不建立长期阅读记录。知识需求只在用户明确提交后写入。
