# 开发与验证 Just Run

首次维护先[准备源码环境](#从本仓运行)。要在业务项目试用改动，先看[跨仓协作](#跨仓协作)与[本机制品联调](local-trial.md)。已有环境时，先[选择检查](#选择检查)，再按[改动范围](#维护与复跑)定位具体场景。以下命令在 JR 仓库根目录运行。

## 从本仓运行

准备 [Node.js 24.18+](../../package.json)、pnpm 11.9.0 和 Bun。pnpm 按锁文件恢复依赖，Bun 运行仓库脚本。首次获取源码时一并检出调度内核：

```sh
git clone --recurse-submodules https://github.com/zxyycom/just-run.git
cd just-run
```

已有检出或切换版本后，在保留子模块本地工作的前提下，用 `git submodule update --init --recursive` 对齐 `vendor/scheduler-core`。使用 JR 源码需要内核文件；[单独验收内核](../testing/scheduling.md#何时另验内核)按改动选择。

```sh
bun run setup:dev
bun run just-run check
bun run just-run --help
```

`setup:dev` 按锁恢复根包和[默认开发清单](../../scripts/dev-plugins.json)中的插件。清单服务于主线构建、测试和基准；用户安装的内容由[交付选择](../distribution/package.md#选择入口和内联库)决定。

`check` 应返回 `ok: true`，`entry` 指向本仓的[源码入口](../../plugins/launcher/main.ts)；`--help` 应列出 JR 命令。

要换目录试源码，在仓库根按[临时使用两个命令](../installation/start.md#临时使用两个命令)定义会话函数，把第一行的 `just-run.min.mjs` 换成 `plugins/launcher/main.ts`。

进入 `examples/command-tree/`，用 `jr notes --help` 看项目命令，用 `global-jr check` 核对入口仍指向本仓。

## 维护独立插件

对[默认清单](../../scripts/dev-plugins.json)外的插件，在主线环境上按相对 `plugins/` 的目录名追加。先阅读受信源码中的开发脚本，例如：

```sh
bun run setup:plugin extensions/system-one
bun run gate --plugin extensions/system-one
```

插件声明了包依赖时须提供锁。`setup:plugin` 先运行插件的 `setup:dev` 脚本（如有），再按该锁安装。

System One 的[准备脚本](../../plugins/extensions/system-one/setup.ts)需要 tar。它为[源码工作区](../../plugins/extensions/system-one/pnpm-workspace.yaml)准备两项本地依赖：review 示例直接使用 Magpie，统计功能可选用 Metrics。消费项目按发布包声明的版本解析依赖。

`gate --plugin` 在主线检查之外追加该插件的类型检查和目录内的 `*.test.ts`、`*.test.mjs`，可重复传入。清单外插件有改动但未点名时，门禁只提示补验。

`gate --plugin` 和 `check --plugin` 缺少必需依赖（含必需的 peer 依赖）时会失败，不会隐式安装。合入前按[专项验证](../testing/integrations.md#独立插件与统计库)补验交付边界。

### 单独消费源码入口

先看插件的 `package.json`。本地 `link:` 只连接目录，不会为目标目录安装依赖。复制同版源码时保留相对布局，移除旧链接，在每个有锁的包里按锁恢复。
例如[独立笔记命令](../../plugins/cli/examples/command-tree/standalone.md)只需 CLI 源码包，既不需要仓库根依赖，也不需要调度内核。

按[入口依赖图](composition.md)选能力。使用需要可选依赖的入口时，须让**实际导入它的包**能解析该依赖，包括标为可选的 peer。升级旧调用方见[源码导入和参数](composition.md#更新源码导入和参数)。

| 选用的入口 | 何时还要准备什么 |
| --- | --- |
| [DSL](../../plugins/dsl/README.md) 的 `/document`、`/tasks` 与 `/request` | 前两者无需 Execution。导入 `/request` 就要能解析 `@just-run/execution/policy`，即使请求没有 `schedule`。校验额度无需内核，检查 `schedule.relations` 时会加载内核的关系模型 |
| CLI 的 `/tree`、`/target` 与 `/terminal` | 命令树直接调用函数和处理终端结果只需 CLI。`/target` 解析目标需 Contracts，执行动作再加 Execution，选原生进程绑定时还需 [Native Process](../../plugins/native-process/README.md) |
| [Contracts](../../plugins/contracts/README.md) 和 [Schema](../../plugins/schema/README.md) | JSON、槽位、普通声明展开和锁解析无需 Ajv。校验契约用 `@just-run/schema`，预检请求用它的 `/preflight` |
| [Actions](../../plugins/actions/README.md) 的 `/bind`、`/read` 与主入口 | `/bind` 只用 Contracts；`/read` 查声明还需 DSL 和 Schema。主入口用 Execution 调用本地 JS/TS 模块。跨清单、原生进程或远端服务要换用相应的[组合入口](composition.md#从使用方式找到实现) |
| [Manager](../../plugins/manager/README.md#选择入口) | 查询和分派独立脚本用生产依赖，按链接目标准备 Declarations 和 CLI 的 peer。结构化命令、请求、安装、作者命令和设置管理所需的 peer 由默认 [Launcher](../../plugins/launcher/README.md) 提供 |
| Declarations | `/discovery` 需 CLI，校验设置声明需 Settings，生成类型相关契约需 TypeScript。只读动作可用 [`/manifest` 的 `readActions`](../../plugins/declarations/manifest.ts)，省去这三项 |
| [Settings 源码包](../../plugins/settings/package.json) | `/schema` 校验声明，`/layers` 合并配置。主入口实际执行[取值请求](../../plugins/settings/requests.md)或授权回调时，还需 `@just-run/local` 和 `@just-run/execution` |
| Runtime 的 [`/data` 与 `/handoff`](../../plugins/runtime/data.md) | 内存数据读写、传值与借用只需必装依赖。订阅变化或用内存提供方增量交接时，还需 `@just-run/events` |
| 按地址连接 | 只需传输和回执时用 [Remote](../../plugins/service/remote/README.md) 的 `openRemote`；需要应用调用接口用 [Runtime 的 /remote](../../plugins/runtime/README.md#连接服务)。按实例名连接用 `/service` |
| 本地附件 | 上传前由 Inputs 展开槽位；有 `schedule` 时须先加载调度策略，校验通过后才能上传 |
| Events 的服务动作 | 向服务上报、订阅需要 Service 客户端，本地索引不需要它 |

例如，只按地址连接时，用 Remote 的独立锁准备客户端。要连服务端一起恢复，用 Service 的工作区锁。

1. 保留 `plugins/{contracts,dsl,schema}` 和 `plugins/service/remote` 的相对布局。
2. 在 `dsl`、`schema`、`remote` 各自运行 `pnpm install --ignore-workspace --prod --frozen-lockfile --ignore-scripts`。`contracts` 无需安装依赖。
3. 把 `@just-run/remote` 链到使用方。

在 JR 源码检出中用 `bun run setup:dev` 恢复上述开发链接。只在各包运行 `pnpm install --prod` 会省略用于提供这些 peer 的开发依赖，不能据此启动完整 JR。
消费[交付库和插件包](../distribution/package.md)时以交付清单为准，不要把源码目录的链接带到目标机。隔离复验的目录布局、输入和结果见[入口独立性调查](../records/investigations/261226-verify-plugin-independence.md)。

## 跨仓协作

提交场景或已有改动、回复使用方和判断能否关闭 Issue 或 PR，见[跨仓贡献指南](contributing.md)。业务项目日常使用稳定版；联调时用独立入口和 `JR_HOME` [试用开发制品](local-trial.md)，保留全局安装和项目锁定的版本。

## 选择检查

日常用 `bun run gate` 检查类型、Markdown 本地链接和锚点。
[门禁](../../scripts/gate.ts)按上次提交（`HEAD~1...HEAD`）、已暂存和未暂存的改动及未忽略的新文件选测。Git 差异不可靠时运行全部常规测试。

核对输出中的 `passed` 和 `not selected`。选中的检查失败或不可用时，门禁返回非零。任务跨多个提交或还要检查其他调用方时，按[改动范围](#维护与复跑)补验：

| 目标 | 命令 |
| --- | --- |
| 在自动选择之外追加一个或多个领域 | `bun run gate --scope hosting --scope relations` |
| 运行主线全部常规测试与静态检查 | `bun run gate --all` |
| 查看可选领域和参数 | `bun run gate --help` |
| 只检查 TypeScript | `bun run check` |
| 审阅项目的目录外引用 | `bun run boundaries plugins/cli`；受信源码加 `--imports` 补查传递导入 |
| 发现缺少阅读入口的插件、不可达页面和过长正文 | `bun run docs` |

`--scope` 和 `--all` 二选一。制品、服务启停、外部工具和性能测量按需[单独运行](../testing/strategy.md#按任务选择流程)。[文档结构提示](guides.md#审阅长度与阅读路径)供人工判断。

## 查询计划与决策

- **实施计划**：用 `bun run change list` 查看当前计划。首次使用先用 `bun run setup:change` 恢复依赖。
- **长期取舍**：用主题词搜索活动决策，例如 `bun run decision search 拓扑队列`。候选另用 `bun run decision candidates` 查看。首次使用按 [Decision Records 的运行前置](../../.agents/skills/decision-records/SKILL.md#工具运行前置)安装。

## 维护与复跑

改动公开用法时，对照同一任务改动前后的写法，看看[使用者能少操心什么](philosophy.md#留给以后的自己)。改请求语法，可以用[三个镜头](../../examples/README.md#运行三镜头示例)核对共用输入和逐项差异；改插件接口，试试[第二个项目](../records/decisions/261218-design-for-the-next-consumer.md)能否单独复用其中一步。

修改实现先查[编码规范](coding-style.md)，设计和审查用例查[测试策略](../testing/strategy.md)。安装、服务和恢复验证遵守[隔离与证据](../testing/strategy.md#隔离与证据)。交付前[核对取舍与落地情况](knowledge-maintenance.md#交付前反查)。

| 这次改什么 | 常规测试领域 | 复跑与专项验收 |
| --- | --- | --- |
| 请求展开、本地执行、数据交接 | `execution` | [从清单到调用](../testing/projects.md#从清单到调用) · [程序接口](../testing/runtime.md) |
| 项目加载、命令、签名或组合 | `projects` | [维护根清单](#维护根清单) · [项目与命令](../testing/projects.md) |
| 来源、安装、发现或短命令 | `installation` | [从安装到查询](../testing/projects.md#从安装到查询) |
| 声明生成、打包、发布或首装 | `distribution` | [独立构建](#独立构建-just-run) · [构建与首装演练](build.md) |
| 托管、绑定、故障停发或原单接续 | `hosting` | [托管服务](../testing/service.md) · [保存和恢复](../testing/scheduling.md#验证保存和恢复) |
| 同批前置关系 | `relations` | [前置、阻断与清理](../testing/scheduling.md#验证同批关系) |
| 资源准入、插队或快照 | `scheduling` | [资源调度与保存](../testing/scheduling.md) |
| 调用方、事件或计时 | `service` | [程序接入](../testing/runtime.md) · [服务启停与交付](../testing/service.md) |
| 媒体输入、原生命令或对象存储 | `integrations` | [外部工具与可选项目](../testing/integrations.md) |

改 README、示例或随版 Skill 时，按[维护使用说明](guides.md)和[维护随版 Skill](guides.md#维护随版-skill)核对交付物。比较加载、交接、排队或保存成本时，先[核对工作量与性能](#核对工作量与性能)。

## 维护根清单

修改[根清单](../../jr.yaml)时，先按[现行字段](../projects/manifest.md)找到对应入口。维护命令时区分两类：

- **公开命令**：`jr` 和 `global-jr` 共用 `$/defs/cli`。沿 `commands.$merge` 找到声明子命令的插件，修改签名、帮助和绑定。
  例如 `builder#cli` 通过[制品命令](../../plugins/distribution/jr.yaml)挂载[构建插件](../../plugins/build/jr.yaml)的 `build` 和 `publish`，使用[默认构建和本地发行](../distribution/build.md#构建与发布)。
- **作者命令**：顶层 `commands` 选择[正式发行](../../requests/release.yaml)、[文档审阅](../../requests/docs.yaml)和[启动测量](../../requests/measure-startup.yaml)等请求。它们与普通请求共用 `plugins`，仅开发时需要的绑定按[开发用途](../projects/manifest.md#运行依赖与作者命令)标记。
  `release` 通过回调组合版本联动、构建、本地发行、离线打包和摘要核对。验收流程见[复验候选](releasing.md#本机复验候选)。

新增约定时，说明字段路径、由谁读取和省略时的行为，核对与已有字段的冲突。
按[清单演进方向](../records/decisions/261225-locate-plugin-inputs-by-convention.md)，字段位置由项目统一约定，业务格式和校验交给使用数据的插件。

按[范本选择原则](../records/decisions/261217-treat-jr-yaml-as-a-project-example.md)在普通项目中试用。声明命令可参考[笔记项目](../../examples/command-tree/jr.yaml)；要转交原始参数，再参考根入口的[参数转发](../../plugins/cli/inputs.md#转交原始参数)。

以本地执行为例，在仓库根用 `bun run just-run run --help` 看参数，用 `bun run just-run inspect plugins/local/jr.yaml` 查[展开的声明](../projects/create.md#读取展开后的清单)。

### 按职责定位实现

审阅一项能力时，先确定调用方使用的[入口](composition.md)，有清单时再看所选声明，按[报告字段](../../plugins/extensions/project-review/README.md#读报告)区分依赖发生的阶段。
目录外引用是线索，独立交付仍须在隔离目录中复跑。

- [Contracts](../../plugins/contracts/package.json) 定义数据和绑定，[Schema](../../plugins/schema/README.md) 校验动作契约，[CLI](../../plugins/cli/syntax.ts) 解释命令签名，[DSL](../../plugins/dsl/package.json) 读取文档和请求。
- [本地执行](../../plugins/local/README.md)、[托管服务](../../plugins/service/README.md)和 [Runtime](../../plugins/runtime/README.md)共用[执行层](../../plugins/execution/README.md)。
  [调度适配](../../plugins/execution/scheduling/scheduler.ts)调用独立内核。
- [源码启动器](../../plugins/launcher/source.ts)从宿主清单读取[启动参数](../distribution/standalone.md#运行时与启动参数)，与独立制品共用 [Launcher](../../plugins/launcher/package.json) 公开的 `start` 函数。
  Launcher 提供 [check](../../plugins/launcher/check.ts)，[使用说明插件](../../skills/just-run/jr.yaml)提供 `skill`。
- [管理插件](../../plugins/manager/jr.yaml)选择[目标项目](../../plugins/manager/target.ts)，负责[命令分派](../../plugins/manager/dispatch.ts)和查询。安装作者目录时，还提供[构建与本地发行](../../plugins/build/author.ts)。
- [安装插件](../../plugins/install/README.md)维护依赖与命令部署，包操作交给 [pnpm 插件](../../plugins/pnpm/README.md)。
  直接调用 `manageDependencies` 时，用 `consumerManifest` 指定本地使用方清单，按需传入 `buildAuthor`、随版资源目录 `resources` 或[命令链接的启动入口](../installation/commands.md#管理独立命令)。
- CLI 处理[终端结果](../../plugins/cli/terminal.ts)，输入插件负责[读取请求和准备附件](../../plugins/inputs/README.md)。
- [扩展插件](../../plugins/README.md)的源码集中在 `plugins/extensions/`。项目声明决定交付范围，[资源映射](../../scripts/resources.ts)决定安装路径。
- [Actions](../../plugins/actions/README.md) 读取本地动作。[Declarations](../../plugins/declarations/README.md) 描述项目和清单引用；[列出命令与动作](../../plugins/declarations/discovery.ts)只需声明，[准备调用](../../plugins/local/requests.ts)还需执行能力。
- 跨清单查询和调用都按声明[定位依赖](../../plugins/sources/README.md)，读取[发行契约](../../plugins/sources/release.ts)和[本地锁与缓存](../../plugins/sources/cache.ts)。
- [管理命令](../../plugins/manager/settings.yaml)从项目发现设置，[Settings](../../plugins/settings/README.md)负责取值。
- [构建](../../plugins/build/README.md)处理独立入口和制包。[制品命令](../../plugins/distribution/README.md)再组合[离线交付](../../plugins/delivery/README.md)。普通项目可直接[分发命令树](../distribution/build.md#分发命令树)；自定义构建请求和 [`resources.call`](../distribution/resources.md) 会运行作者代码。

同仓源码包用 `package.json` 的 `exports` 指定可导入的入口。例如[服务](../../plugins/service/package.json)用 `link:` 声明对[路径检查](../../plugins/paths/README.md)的依赖，从 `@just-run/paths` 导入。
这类链接用于本仓开发。独立交付时，按[插件包规则](../distribution/package.md)核对消费方实际能加载的文件和依赖。

[仓库脚本](../../scripts/)负责准备依赖、选择测试和组装本仓资源与发行物。
[资源脚本](../../scripts/resources.ts)按插件的公开动作定位随版模块。[Delivery](../../plugins/delivery/package.json) 的 `./install` 和 `./start` 是给构建器的脚本入口，只取路径，不在构建进程中导入执行。

## 独立构建 Just Run

要生成可直接试装的 ZIP 和离线包，见[本机复验候选](releasing.md#本机复验候选)。只需构建目录或本地发行源时，用下面的命令。

[构建脚本](../../scripts/build.ts)用 Node 调用 [`@just-run/build/author`](../../plugins/build/author.ts) 的 `authorCommand`，固定传入 JR 根清单。
从其他目录运行它仍构建 JR。`global-jr build` 则查找当前目录最近的项目。两者都优先执行目标项目显式声明的 `commands.build`。

按[源码运行说明](#从本仓运行)准备依赖，用 `bun run build` 构建到默认的 `dist/`。要保留现有输出，改用新目录。第二步只在需要本地发行源时运行：

```sh
bun run build ./jr-out
bun run just-run publish ./jr-out ./jr-feed
```

- 核对第一步返回的 `path` 与 `directory` 都指向输出目录，`entries.cli` 的两个命令[共用一个文件](../distribution/standalone.md#示例jr-如何共用一个文件)。第二步返回发行源的 `name`、`version` 和 `manifest`。
- 只需独立命令时，第一步生成的 `just-run.min.mjs` 可单独[运行 JR](../installation/start.md#运行-jr)并读取内嵌 Skill。Windows 示例见[验证两个命令链接](build.md#验证两个命令链接)。
- 需要完整发行版时，保留整个输出目录。用 `node tests/distribution/bootstrap.integration.ts ./jr-out` 对构建目录验收首装。
- [可选项目](../../plugins/README.md#可选项目)按各自说明接入。供应用嵌入的 [Node 库](../testing/runtime.md#打包和消费-node-库)单独打包。

## 核对工作量与性能

用[性能分析与优化](../../.agents/skills/performance-optimization/SKILL.md)推导成本、选择对照并判断是否值得改动。JR 的命令与读数按路径查：[入口与重复调用](performance.md#入口与重复调用)、[准入与保存成本](performance.md#准入与保存成本)、[交接与绑定成本](performance.md#测量交接与绑定成本)。
