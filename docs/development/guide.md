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
bun run just-run --help
bun run just-run run --help
```

`setup:dev` 按锁恢复根包和[默认开发清单](../../scripts/dev-plugins.json)中的插件。
清单按主线构建、测试和基准的需要选择项目，使用相对 `plugins/` 的完整目录名，如 `build`、`service`。
用户安装的内容由[交付选择](../distribution/package.md#选择入口和内联库)决定。

确认 `just-run --help` 列出 JR 命令，`run --help` 显示本地执行的参数。要用源码提供 `jr` 和 `global-jr`，按[临时使用两个命令](../installation/start.md#临时使用两个命令)设置会话函数，入口选 `./plugins/launcher/main.ts`。再按[笔记教程](../../README.md#试用笔记工具)试用命令和动作。

## 维护独立插件

在主线环境上按 `plugins/` 下的目录名追加插件。先阅读受信源码中的开发脚本，例如：

```sh
bun run setup:plugin extensions/system-one
bun run gate --plugin extensions/system-one
```

插件声明了包依赖时须提供锁。`setup:plugin` 先运行插件的 `setup:dev` 脚本（如有），再按该锁安装。

System One 的[准备脚本](../../plugins/extensions/system-one/setup.ts)需要 tar。它为[源码工作区](../../plugins/extensions/system-one/pnpm-workspace.yaml)准备两项本地依赖：review 示例直接使用 Magpie，统计功能可选用 Metrics。消费项目按发布包声明的版本解析依赖。

`gate --plugin` 在主线检查之外追加该插件的类型检查及目录内的 `*.test.ts`、`*.test.mjs`，可重复传入。清单外插件有改动但未点名时，门禁只提示补验。

`gate --plugin` 和 `check --plugin` 都会在缺少必需依赖（包括必需的 peer 依赖）时返回非零，不会隐式安装；先运行 `setup:plugin` 再复跑。合入前按[专项验证](../testing/integrations.md#独立插件与统计库)核对常规测试未覆盖的交付边界。

## 跨仓协作

提交场景或已有改动、回复使用方和判断能否关闭 Issue 或 PR，见[跨仓贡献指南](contributing.md)。业务项目日常使用稳定版；联调时用独立入口和 `JR_HOME` [试用开发制品](local-trial.md)，保留全局安装和项目锁定的版本。

## 选择检查

日常运行 `bun run gate`。[门禁](../../scripts/gate.ts)总会检查 TypeScript、Markdown 本地链接和标题锚点，再按最近一次提交（`HEAD~1...HEAD`）、已暂存和未暂存的改动、未忽略的新文件选测。Git 无法提供可靠差异时，运行全部常规测试。

核对输出中的 `passed` 和 `not selected`。选中的检查失败或不可用时，门禁返回非零。任务跨多个提交或还要检查其他调用方时，按[改动范围](#维护与复跑)补验：

| 目标 | 命令 |
| --- | --- |
| 在自动选择之外追加一个或多个领域 | `bun run gate --scope hosting --scope relations` |
| 运行主线全部常规测试与静态检查 | `bun run gate --all` |
| 查看可选领域和参数 | `bun run gate --help` |
| 只检查 TypeScript | `bun run check` |
| 审阅项目的目录外引用 | `bun run boundaries plugins/cli`；受信源码加 `--imports` 补查传递导入 |
| 定位长页、长行、长段落和入口未覆盖的文档 | `bun run docs` |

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

其他项目会直接仿写 JR 的 YAML。修改清单、构建请求或示例时，按[范本选择原则](../records/decisions/261217-treat-jr-yaml-as-a-project-example.md)在普通项目中试用。比如，声明新命令可参考[笔记项目](../../examples/command-tree/jr.yaml)；需要把原始参数交给下游时，再参考根入口的[参数转发](../../plugins/cli/inputs.md#转交原始参数)。

[package.json](../../package.json) 管理 Node 依赖和开发脚本。修改 `jr` 命令时按以下步骤核对：

1. 从[根清单](../../jr.yaml)的 `exports.cli` 找命令。`jr` 和 `global-jr` 共用 `$/defs/cli`。
   `check`、`skill` 直接绑定；其他签名、帮助和动作由合并进来的项目维护。
2. 用 `bun run just-run run --help` 核对本地执行签名，再用 `bun run just-run project inspect plugins/local/jr.yaml` 查看[展开的声明](../projects/create.md#读取展开后的清单)。
3. 顶层 `commands` 选择[构建](../../requests/build.yaml)、[发行源](../../requests/publish.yaml)和[发行附件](../../requests/release.yaml)请求。
   [文档审阅](../../requests/docs.yaml)、[依赖审阅](../../requests/boundaries.yaml)和[启动测量](../../requests/measure-startup.yaml)也由作者请求组合。
   它们和普通请求共用 `plugins`，按[开发用途](../projects/manifest.md#运行依赖与作者命令)标记默认排除的绑定。

### 按职责定位实现

审阅一项能力时，从它自己的清单开始，按[报告字段](../../plugins/extensions/project-review/README.md#读报告)区分依赖发生的阶段。
目录外引用是线索，独立交付仍须在隔离目录中复跑。

- [动作契约](../../plugins/contracts/package.json)定义数据、绑定、命令签名和校验。[DSL](../../plugins/dsl/package.json)解析和展开请求。
- [本地执行](../../plugins/local/jr.yaml)、[托管服务](../../plugins/service/jr.yaml)和 [Runtime](../../plugins/runtime/README.md)共用[执行层](../../plugins/execution/index.ts)。
  [调度适配](../../plugins/execution/scheduling/scheduler.ts)调用独立内核。
- [JR 根清单](../../jr.yaml)组合各插件的命令。Launcher 提供 [check](../../plugins/launcher/check.ts)，[使用说明插件](../../skills/just-run/jr.yaml)提供 `skill`。
  [源码入口](../../plugins/launcher/main.ts)交给 [Launcher](../../plugins/launcher/source.ts) 读取 `buildRuntime`，与独立制品共用[环境选择](../../plugins/launcher/start.ts)。
- [管理插件](../../plugins/manager/jr.yaml)选择[目标项目](../../plugins/manager/target.ts)，负责[命令分派](../../plugins/manager/dispatch.ts)和查询。
  [安装插件](../../plugins/install/install.ts)维护依赖与命令部署；安装作者目录时，管理插件提供[构建与本地发行](../../plugins/build/author.ts)。
  直接调用 `manageProject` 的宿主按需传入 `buildAuthor`、随版资源目录 `resources` 或[命令链接的启动入口](../installation/commands.md#管理独立命令)。
  CLI 处理[终端结果](../../plugins/cli/terminal.ts)，输入插件负责[读取请求](../../plugins/inputs/invocation.ts)。
- [扩展插件](../../plugins/README.md)的源码集中在 `plugins/extensions/`。项目声明决定交付范围，[资源映射](../../scripts/resources.ts)决定安装路径。
- [项目加载](../../plugins/project/loader.ts)按声明[定位依赖](../../plugins/project/source.ts)，读取[发行契约](../../plugins/project/release.ts)和[本地锁与缓存](../../plugins/project/cache.ts)。
  [Declarations](../../plugins/declarations/README.md)描述项目、公开入口和清单引用。
  [管理命令](../../plugins/manager/settings.yaml)从项目发现设置，[Settings](../../plugins/settings/README.md)负责取值。
- [构建项目](../../plugins/build/jr.yaml)处理作者命令和交付选择。普通项目可直接[分发命令树](../distribution/build.md#分发命令树)；自定义构建请求和 [`resources.call`](../distribution/resources.md) 会运行作者代码。

同仓源码包用 `package.json` 的 `exports` 指定可导入的入口。例如[服务](../../plugins/service/package.json)用 `link:` 声明对[路径检查](../../plugins/paths/package.json)的依赖，从 `@just-run/paths` 导入。
这类链接用于本仓开发。独立交付时，按[插件包规则](../distribution/package.md)核对消费方实际能加载的文件和依赖。

[仓库脚本](../../scripts/)负责准备依赖、选择测试和组装本仓资源与发行物。
[构建引导](../../scripts/build.ts)在 Node 中把根清单交给[作者命令](../../plugins/build/author.ts)，从其他目录调用时也构建 JR 本身。

## 独立构建 Just Run

要生成可直接试装的 ZIP 和离线包，见[本机复验候选](releasing.md#本机复验候选)。只需构建目录或本地发行源时，用下面的命令。

按[源码运行说明](#从本仓运行)准备依赖，用 `bun run build` 构建到默认的 `dist/`。要保留现有输出，改用新目录：

```sh
bun run build ./jr-out
bun run just-run publish ./jr-out ./jr-feed
```

- 只需独立命令时，第一步生成的 `just-run.min.mjs` 可单独运行 JR 并读取内嵌 Skill。源码和独立文件都默认启动 `jr`；用 `JR_INVOKED_AS=global-jr` 选择全局入口。Windows 示例见[验证两个命令链接](build.md#验证两个命令链接)。
- 需要完整发行版时，保留整个输出目录供第二步生成本地发行源。用 `node tests/distribution/bootstrap.integration.ts ./jr-out` 对构建目录验收首装。
- [可选项目](../../plugins/README.md#可选项目)按各自说明接入。供应用嵌入的 [Node 库](../testing/runtime.md#打包和消费-node-库)单独打包。

## 核对工作量与性能

用[性能分析与优化](../../.agents/skills/performance-optimization/SKILL.md)推导成本、选择对照并判断是否值得改动。JR 的命令与读数按路径查：[入口与重复调用](performance.md#入口与重复调用)、[准入与保存成本](performance.md#准入与保存成本)、[交接与绑定成本](performance.md#测量交接与绑定成本)。
