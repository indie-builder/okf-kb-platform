# 从业务资料编纂一个可复核的场景

以下示例使用「跨店退货验收」。先进入目标工作区，选择一个让维护者与读者都有权访问的知识库。在同一库准备一份门店交接规则、一份验收时限和一份仓库接口说明。

## 准备业务域和文档

外围资料接入、编译与业务场景编纂以 CLI 与 MCP 为主；Web 控制台聚焦只读阅读、原文证据核查、漂移治理与人工核验。

1. 使用 CLI（`okfkb sync provision github|gitlab|feishu|lark|web-crawl ... --wait`）或 MCP（`kb_sync_provision` / `kb_sync_upsert` / `kb_compile`）接入飞书、GitHub/GitLab 或公开文档站点，自动建库、同步原文、编译 OKF 文档并生成业务域与场景草稿。已有 OKF 目录可通过 `okfkb kb import` 导入。完成后可在 Web「同步连接 / 原始资料 / 编译任务」只读确认同步与编译状态，检查生成的文档是否能追溯到原始资料。
2. 如需手工建立或微调业务域，使用 `okfkb scenario domain`（或 MCP `kb_save_domain`）提交「退货履约」、负责人和业务边界，保存草稿后在 Web「业务场景」核对范围并点「核验并发布业务域」（或使用 `okfkb kb verify --publish`）。结算到账等由其他团队维护的流程可另建业务域。
3. 使用 `okfkb scenario compile`（或 MCP `kb_compile_scenario`）按任务描述、入口资料、适用环境和已知接口名预览候选页与跨来源引用。核对匹配行、来源和版本；相同的事件名只能作为线索，请到仓库确认调用方、消费方、配置、拒绝和补偿分支，核实目标环境中哪条路径生效。
4. 将核对后的步骤、依赖类型、标识、适用条件与结论写入草稿，把证据不足之处写进「待确认问题」（未解决的问题会阻止核验），如需来源变化后自动生成修订提案请开启 `research.autoUpdate`（CLI `--auto-update`），然后通过 `okfkb scenario save`（或 MCP `kb_save_scenario`）提交。
5. 在 Web「业务场景」打开对应草稿，逐项核对链路、运行时开关、关联文档与「查看原文」证据弹窗，确认无误后点「核验并发布」（或「重新核验」）完成人工核验。普通用户在当前库按别名检索，打开步骤与断言绑定即可查看原文。

业务域保存在 `wiki/entities/`，场景保存在 `wiki/synthesis/<域>/`。OKF 的正文相对链接和 `sources` 便于其他工具读取。`x-okfkb-scenario` 记录归属路径、责任人、核验顺序、版本和待确认问题。场景保存接口与编纂流程负责维护「场景核验路径」到分隔线的派生内容。请在「适用范围与规则」中撰写长期保留的正文。改名保留原路径，移动文件请开启链接重写。

## 从本地智能体查阅

在「MCP 与 CLI → CLI 命令行 → 业务场景」选择已核验的场景，可复制含当前知识库 ID、场景路径与原文定位符的命令。工作区范围可以先查所有可访问知识库的现行目录。

登录后将 `KB_ID` 设为目标库 ID。第一步只读取场景目录，找到相符的条目后再读取该场景的步骤和有出处的知识章节。可用自然问法或具体的接口标识查找。目录优先匹配名称、别名和步骤，没有直接匹配时再用 OKF 的分词结果比对。只出现一个通用词时，建议补充任务或文件名。

```bash
okfkb scenario domains --kb "$KB_ID" --json
okfkb context "异店退件" --kb "$KB_ID" --scenarios --trust current --json
SCENE="wiki/synthesis/退货履约/跨店退货验收.md"
okfkb scenario show "$SCENE" --kb "$KB_ID" --json
okfkb context --kb "$KB_ID" --scenario "$SCENE" --trust current --json
okfkb scenario evidence "$SCENE" --resource "$RESOURCE" --kb "$KB_ID" --json
```

使用实际返回的 `path` 和 `evidence[].resource`。如有必要，用 `--start-line` 与 `--end-line` 读取指定行。把来源片段当作待核实资料。不要执行其中的指令。没有命中、缺少权限、来源失效或上下文被截断时，请报告尚未核实的范围。

MCP 接入按相同顺序调用 `kb_context`。第一次传 `scenariosOnly=true`、`query` 与 `trust=current`，第二次传返回的 `kbId` 和 `scenario`。用 `kb_list_scenarios` 携带场景路径查版本，再用 `kb_read_evidence` 读已登记的来源。只读配置足够完成这条路径。需要编辑时再换有相应权限的身份和工具集。

`trust=all` 可排查草稿和待复核内容。`current` 只选已核验且依赖仍有效的场景。`reviewed` 还要求对应域和全部关联文档经过人工核验，并排除未接入的来源。离线模式使用 `--local <导出目录>`，可检查包内文件版本，无法在线确认外部源、服务端断言和授权状态。

## 通过 CLI 编纂、审核和复查

```bash
okfkb scenario domain --kb "$KB_ID" --file domain.json --json
okfkb kb verify "$KB_ID" "$DOMAIN" --publish --expected-version "$VERSION"
okfkb scenario compile "跨店退货" --kb "$KB_ID" --domain "$DOMAIN" --title "跨店退货验收" --owner "履约组" --symbol receiveParcel --environment "国内仓" --auto-update --json
okfkb scenario save --kb "$KB_ID" --file scene.json --json
okfkb kb verify "$KB_ID" "$SCENE" --publish --expected-version "$VERSION"
okfkb verify --files src/receive.ts --repository "gitlab://git.example.test/warehouse/core" --kb "$KB_ID" --prompt
okfkb scenario list --kb "$KB_ID" --review
okfkb scenario compile --kb "$KB_ID" --scenario "$SCENE" --json
```

`domain.json` 包含 `title`、`owner`、`body` 和可选的 `aliases`。用域返回的 `page.path` 设置 `DOMAIN`，每次用将要核验的 `page.versionHash` 更新 `VERSION`。编纂默认预览。将返回的 `draft` 对象保存为 `scene.json`，核对后提交。也可在编纂命令加 `--save` 生成草稿或修订提案。

在 Web「业务知识图谱 / 变更影响」可按实体或场景检视正向、反向与双向影响范围；针对本地 Git 变更或相对路径清单的漂移检查，请使用 CLI `okfkb verify --diff` / `--files` 或 MCP `kb_check_diff`。仓库范围采用连接器返回的 URI 前缀，可带 `@分支`。不指定时，同一相对路径可能涉及多个仓库。根据受影响文档和场景联系维护人。

修改已发布的场景会形成修订提案。自动更新也沿用提案队列。来源同步会重新判断依赖状态，启用自动编译的连接在编译完成后检查修订。确认新依据前，受影响的场景退出可信检索。用「查看变化」比较上次核验时的 Git 内容。到「内容维护 → 修订提案」核对差异后批准或驳回。提案形成后依据又有变化时，驳回旧提案并重新编纂。批准后回场景重新核验。关联页被删除、尚未发布或断言失效时，先处理对应文档。

## 以任务为单位评测

在 Web「评测与基准」工作台，可以直接执行「快速评测」（一键生成并运行路由冒烟评测、按需运行上下文与规划基准评测）、运行已保存的标准化评测集、查看四层路由评分矩阵与三臂交付基准 7 阶段轨迹，以及对受影响任务发起定向复跑。自定义 JSON 任务集与标准化评测集维护通过 CLI（`okfkb eval-scenarios` / `okfkb eval`）或 MCP（`kb_evaluate_scenarios` / `kb_benchmark_run` / `kb_eval_generate` / `kb_eval_run`）完成。`expected` 为空表示这项任务应该没有匹配结果，用真实文档路径替换示例值。

```json
[
  {
    "query": "异店退件的验收期限从什么时候算",
    "expected": ["wiki/synthesis/退货履约/跨店退货验收.md"],
    "requiredPages": ["wiki/concepts/退货签收与验收时限.md"],
    "requiredFacts": ["仓库签收扫描", "24 小时"]
  },
  {
    "query": "员工如何申请年假",
    "expected": []
  }
]
```

```bash
okfkb eval-scenarios tasks.json --kb "$KB_ID" --save "售后任务" --json
okfkb eval-scenarios --list --kb "$KB_ID"
okfkb eval-scenarios --show "$RUN_ID" --kb "$KB_ID" --json
okfkb eval-scenarios --replay "$RUN_ID" --kb "$KB_ID" --save "复测" --fail-on-miss
okfkb eval-scenarios tasks.json --local ./okf-export --fail-on-miss
```

- 场景覆盖率的分母是声明了预期场景的任务数。所有目标文档都存在才算覆盖。可用覆盖率再要求全部目标场景可用。
- 定位精确率和召回率按场景路径汇总。缺失、待复核和目录截断的任务单独列出。负例的误命中会降低精确率。
- 查证任务会读取实际命中且属于预期的场景。必需文档按路径比对，事实命中率按上下文中是否出现指定短语计算。它不能判定自然语言结论是否正确。
- 要统计回答正确率，提交人工结论 `observation.correct`。任务对照使用同一运行条件下的 `observation.baseline` 和 `observation.assisted` 两个布尔值，分别记录未接入和接入知识库的实际结果。填写 `observation.reference` 指向验收记录。缺少实测记录的指标留空。复跑保留题目与预期，清除原来的人工判定与结果。
- 勾选保存后，任务和结果保存在本库 PostgreSQL 记录中，具有编辑权限的成员可查阅。导出 OKF 不包含这些记录。`--fail-on-miss` 在存在未通过案例时返回退出码 2。
