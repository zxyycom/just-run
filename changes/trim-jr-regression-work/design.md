# Design

先判断检查能独立拦住哪种错误，再把值得保留的行为放到最容易观察它的层。

## Context

以 `6953d83` 为基线，按[日常测试](../../docs/records/decisions/261223-keep-everyday-testing-lightweight.md)和[领域选测](../../docs/records/decisions/261223-select-gate-tests-by-domain.md)两项决策，分组审查了九域全部常规文件、参数行、子测和相关准备。独立复核以最终代码为准。

## Goals / Non-Goals

优先取消重复工作，而非按比例删用例。规则只留能区分对错的输入；标准输入、进程退出和移源后消费仍在真实调用边界验证。未把成本转入辅助函数或专项脚本，未新增运行机制。

## Decisions

### Intended Change

表中短名对应 `tests/<领域>/<短名>.test.ts`。节点含子测；启动只计确认启动的直接子进程。各域均已审完，无待定组。

| 领域（文件） | 节点 | 启动 | 直跑秒 | 撤掉的工作 | 保留的观察与位置 |
| --- | ---: | ---: | ---: | --- | --- |
| projects（32） | 250→217 | 120→71 | 19.92→12.45 | 自造缓存、重复导出与命令启动、第二轮嵌套门禁、整包复制文档 | `project` 区分本地、下游和显式挂载；`module-command` 验证标准输入、普通模块不加载执行器及移源制品 |
| installation（22） | 162→150 | 109→68 | 19.62→13.71 | 重复建站、接入宿主和查询 | `sources` 预取移源后启用；`global-link-ownership` 保护外来原件、锁和回滚 |
| distribution（16） | 131→89 | 76→39 | 8.15→5.83 | 重复构建、自造消费者、冷门导入语法 | `settings` 区分同值异源；`checksums` 拒绝换件；`version` 中途失败回滚 |
| execution（10） | 67→44 | 5→3 | 1.91→1.47 | 自造客户端、重复竞争排列 | `inputs` 无权零上传；`handoff` 漏报补读；`local` 恢复不重发 |
| integrations（11） | 69→58 | 31→23 | 6.37→4.14 | 旧表与格式矩阵、媒体夹具的 `standaloneFields` | `object-store-defaults` 按批取钥、失败零请求；`object-store-fetch` 保护竞争者文件 |
| hosting（12） | 99→69 | 0→0 | 7.03→4.82 | 重复监听、触发组合和旧布局 | `persistence` 只续查原单一次；`attachment-archive` 拒绝换件并隔离授权 |
| relations（5） | 23→16 | 0→0 | 1.77→1.34 | 重复交错、窄窗口队序及 `host.ts` 失用分支 | `dispatch` 无人查询仍阻断并清理；`queue` 重开同键只启动一次 |
| scheduling（12） | 97→69 | 0→0 | 3.25→2.58 | 内核检查量断言和 `contention.ts` 转发、重复补位与停止排列 | `quota-usage` 额度补位；`recover` 父项失败传播与清理；`recover-stop` 中断后接续 |
| service（7） | 20→17 | 3→2 | 1.61→1.31 | Inputs 独立演示及 `fixtures/inputs.mjs`、重复故障组合 | `remote-client` 仓外调用；`attachment-reads` 验证 HEAD/GET；`client-boundary` 遇 500 不补传、不发单 |

`projects` 的设置组（9 份）由 `settings-providers` 验证逐次读取，批次复用由上表对象存储消费者验证。`settings-cli` 对同一待取请求观察到 `check` 退出 0 且 `ok: false`、`get` 退出 1，并核对预检不执行、受信读取和歧义拒写。工具组（5 份）在 `development-gate` 一轮验证兜底全选和点名失败，`development-setup` 核对根锁与插件锁原文。其余命令与模型组（10＋8 份）保留表中边界，删除失用的 `fixtures/notes-action.mjs`。

### Resulting Impacts

- **仓外消费**：`projects/fixtures/source-consumer.ts` 和 `installation/manager-independent.test.ts` 复制运行依赖时略去类型声明和源码映射。Actions、Settings、Capabilities、Manager、Launcher 五种消费仍分别验证；运行成功不证明声明完整。
- **CLI 依赖**：解析跟踪与消费者检查确认，[终端](../../plugins/cli/terminal.ts)按跨制品标记和退出码识别原生错误，实际加载原生包的 [Local](../../plugins/local/requests.ts) 等保留依赖。仅撤 CLI 的 `@just-run/native-process` 开发链接、可选 peer、元数据及锁项。开发锁中链接 160→159，主线冻结准备仍为 29 次。
- **知识交接**：独立试用从仓库入口找到 `settings-cli`，单跑 7/7；针对首次查找困难补了设置直链。更新了七份测试说明与[性能说明](../../docs/development/performance.md)。按[项目知识维护](../../docs/records/README.md)反查，现行决策仍适用，无候选或新增决定。

## Risks / Trade-offs

部分次级诊断、兼容格式、竞态组合及 Inputs 独立闭包不再单验。争用检查量由既有性能测量观察，CLI `--in` 属环境专项。本轮未跑全量专项、其他平台、独立内核或真实安装部署；隔离副本的冻结恢复不代表新机能纯离线恢复。

## Open Questions

无。

## Implementation Observations

Linux x86_64（WSL2），4 核配额、6 GiB，Node 24.18.0、Bun 1.4.4、pnpm 11.9.0。基线与终稿各测一次，无额外预热；单轮不证明稳定提速。

- **门禁**：`bun run gate --all` 墙钟 65.52→38.68 秒（−41.0%），其中 `projects` 59.8→32.5 秒。终稿 `bun run gate` 35.3 秒，自动选齐九域。两种门禁终稿均 12/12；相对基线多选的是清单外插件补验提示。超时、并发及选域规则未改。
- **复跑**：118 个改动测试文件逐件 `node --test` 通过。按门禁文件顺序分域 `node --test --test-concurrency=2`，墙钟合计 69.64→47.65 秒，区别于整轮门禁。独立 V8 计数轮与计时轮名称、顺序和结果一致，终稿均 729/729，无跳过、取消或待办。
- **代码与场景**：`tests/` 新增 4,714 行、删除 10,132 行。127 个常规文件及顺序不变，25,580→20,258 行；静态注册点 867→707，展开顶层 896→713、嵌套 22→16，合计 918→729 个节点。
- **实际工作**：仅计测试文件进程，不含孙进程和其他线程。启动尝试 345→207、确认 344→206（各有一次 `distribution/imports` 未确认）。`projectWorkspace` 533→463、`put` 2,602→2,055、`copyFile` 5,750→3,788、`writeFile` 9,236→6,384、`compile` 63→38。调用数不相加，也不代表磁盘 I/O。可释放目录创建与清理均为 1,025→711，运行现场已清空。
- **首次失败**：预跑类型检查报 `settings-contract` 异构数组 TS2322。明确元素类型后五组输入和断言不变，单跑 12/12、`bun run check` 和两种门禁通过。预跑未计入对照。
- **依赖验证**：纯链接副本离线冻结成功，旧锁被拒；`bun run check --plugin cli --plugin local` 和 `node --no-global-search-paths tests/distribution/cli-plugin.integration.ts` 通过。CLI 九个导出未解析原生包，仓外源码及移源单文件可用；`manager-independent` 区分原生 JSON false、无 JSON 和同名普通错误，退出码 7/7/1。
- **独立反例**：隔离副本用 `node --test --test-name-pattern` 跑正常、变异、恢复三次，以下四例均退出 0→1→0，命中目标断言。另向 `recover` 注入父项提前失败，原错误及时传出，取消并等待调用结束后 CPU 占用归零。

| 保留测试 | 触发失败的错误 |
| --- | --- |
| `projects/settings-cli` | 拒绝歧义前已覆盖原件 |
| `hosting/persistence` | 结果仍为 17，却多一次 `查17/1` |
| `distribution/settings` | 移开作者、源码及发行源后，同值异源的三组提供方误并成两组 |
| `projects/development-gate` | 类型检查通过，九域和点名标记齐全，仅点名插件失败，门禁却退出 0 |
