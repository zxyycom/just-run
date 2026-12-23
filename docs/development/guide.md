# 开发与验证 Just Run

首次维护先[准备源码环境](#从本仓运行)。要在业务项目试用改动，先看[跨仓协作](#跨仓协作)与[本机制品联调](local-trial.md)。已有环境时，按[改动范围](#维护与复跑)选工作流，或直接[选择检查](#选择检查)。以下命令在 JR 仓库根目录运行。

## 从本仓运行

准备 [Node.js 24.18+](../../package.json)、pnpm 和 Bun。pnpm 按锁文件恢复依赖，Bun 运行仓库脚本。首次获取源码时一并检出调度内核：

```sh
git clone --recurse-submodules https://github.com/zxyycom/just-run.git
cd just-run
```

已有检出或切换版本后，在保留子模块本地工作的前提下，用 `git submodule update --init --recursive` 对齐 `vendor/scheduler-core`。使用 JR 源码需要内核文件；[单独验收内核](../testing/scheduling.md#何时另验内核)按改动选择。

```sh
pnpm install --frozen-lockfile
bun run just-run --help
bun run just-run run --help
```

确认第一条帮助列出 JR 命令，第二条显示本地执行的参数。要用源码提供 `jr` 和 `global-jr`，按[临时使用两个命令](../installation/start.md#临时使用两个命令)设置会话函数，入口选 `./src/cli.ts`。再按[笔记教程](../../README.md#试用笔记工具)试用命令和动作。

## 跨仓协作

提交场景或已有改动、回复使用方和判断能否关闭 Issue 或 PR，见[跨仓贡献指南](contributing.md)。业务项目日常使用稳定版；联调时用独立入口和 `JR_HOME` [试用开发制品](local-trial.md)，保留全局安装和项目锁定的版本。

## 选择检查

| 目标 | 命令 |
| --- | --- |
| 只检查 TypeScript | `bun run check` |
| 检查类型、Markdown 本地链接和标题锚点 | `bun run gate` |
| 追加同批前置关系验证 | `bun run gate --scope relations` |
| 定位长页、拥挤目录和入口未覆盖的文档 | `bun run docs` |

[门禁](../../scripts/gate.ts)在检查失败或不可用时返回非零。[结构审阅](../../scripts/docs.ts)只作提示，可达性按正文相对行内链接估算。

## 查询计划与决策

- **实施计划**：用 `bun run change list` 查看当前计划。首次使用先用 `bun run setup:change` 恢复依赖。
- **长期取舍**：用主题词搜索活动决策，例如 `bun run decision search 拓扑队列`。候选另用 `bun run decision candidates` 查看。首次使用按 [Decision Records 的运行前置](../../.agents/skills/decision-records/SKILL.md#工具运行前置)安装。

## 维护与复跑

改动公开用法时，对照同一任务改动前后的写法，看看[使用者能少操心什么](philosophy.md#留给以后的自己)。改请求语法，可以用[三个镜头](../../examples/README.md#运行三镜头示例)核对共用输入和逐项差异；改插件接口，试试[第二个项目](../records/decisions/261218-design-for-the-next-consumer.md)能否单独复用其中一步。

修改实现先查[编码规范](coding-style.md)，设计和审查用例查[测试策略](../testing/strategy.md)。安装、服务和恢复验证遵守[隔离与证据](../testing/strategy.md#隔离与证据)。交付前[核对取舍与落地情况](knowledge-maintenance.md#交付前反查)。

| 这次改什么 | 从哪里验证 |
| --- | --- |
| 签名、参数、帮助、项目解析或安装 | [维护根清单](#维护根清单) · [项目、命令与安装](../testing/projects.md) |
| 打包、发布、首装或短命令 | [独立构建](#独立构建-just-run) · [构建与首装演练](build.md) |
| README、示例或随版 Skill | [维护使用说明](guides.md) · [维护随版 Skill](guides.md#维护随版-skill) |
| 运行库、生命周期、数据或跨语言调用 | [验证程序接口和接入](../testing/runtime.md) |
| 准入、同批前置、撤销或快照 | [验证资源调度与保存](../testing/scheduling.md) |
| 实例、触发、绑定、闲退或服务交付 | [验证托管服务](../testing/service.md) |
| 原生工具或媒体处理 | [外部工具与可选项目](../testing/integrations.md) |
| 加载、交接、排队或保存成本 | [核对工作量与性能](#核对工作量与性能) |

## 本机统计库

多个工具需要向同一文件写入各自的统计时，参阅[短连接读写和离线打包](../../packages/metrics/README.md)。用 `node --test tests/integrations/metrics.test.ts` 验证只读查询和锁冲突。

## 维护根清单

其他项目会直接仿写 JR 的 YAML。修改清单、构建请求或示例时，按[范本选择原则](../records/decisions/261217-treat-jr-yaml-as-a-project-example.md)在普通项目中试用。比如，声明新命令可参考[笔记项目](../../examples/command-tree/jr.yaml)；需要把原始参数交给下游时，再参考根入口的[参数转发](../../plugins/cli/README.md#转交原始参数)。

[package.json](../../package.json) 管理 Node 依赖和开发脚本。修改 `jr` 命令时按以下步骤核对：

1. [根清单](../../jr.yaml)的 `exports.cli.jr` 和 `exports.cli.global-jr` 都引用 `$/defs/cli`。`defs.cli.commands` 合并[项目管理](../../plugins/just-run/project/jr.yaml)、[构建发布](../../plugins/build/jr.yaml)、[本地执行](../../plugins/just-run/local/jr.yaml)和[调度服务](../../plugins/just-run/service/jr.yaml)的命令，另有根项目直接声明的 `check` 和 `skill`。签名、帮助和动作绑定由提供命令的项目维护。
2. 用 `bun run just-run run --help` 核对本地执行项目的签名，再用 `bun run just-run project inspect plugins/just-run/local/jr.yaml` 查看[展开后的声明](../projects/create.md#读取展开后的清单)。命令动作接收具名字段；根转发用 `argv: true` 保留原始参数。
3. 顶层 `commands` 选择[构建](../../requests/build.yaml)和[发布](../../requests/publish.yaml)请求；请求用到的开发依赖在 `devPlugins` 声明。共享文件名由 `defs.runtime.file` 指定。交付前[重新构建](#独立构建-just-run)，按[安装示例](build.md#验证两个命令链接)核对同一个文件在同一目录下的两种管理范围。

普通项目可直接按[分发命令树](../distribution/build.md#分发命令树)构建，省去 JR 自构建的 `devPlugins`、`commands`、请求文件和 `buildRuntime`。默认构建可静态打包业务模块；声明了 [`resources.call`](../distribution/resources.md) 时会执行资源准备动作。自定义构建请求还会加载项目动作和开发依赖。

## 独立构建 Just Run

按[源码运行说明](#从本仓运行)准备依赖，用 `bun run build` 构建到默认的 `dist/`。要保留现有输出，改用新目录：

```sh
bun run build ./jr-out
bun run just-run publish ./jr-out ./jr-feed
```

- 只需独立命令时，第一步生成的 `just-run.min.mjs` 可单独运行 JR 并读取内嵌 Skill。源码和独立文件都默认启动 `jr`；用 `JR_INVOKED_AS=global-jr` 选择全局入口。Windows 示例见[验证两个命令链接](build.md#验证两个命令链接)。
- 需要完整发行版时，保留整个输出目录供第二步生成本地发行源。用 `node workflows/bootstrap.ts ./jr-out` 对构建目录验收首装。正式发布前用干净检出构建，确认[随版说明](guides.md#准备随版资料)引用的源码提交可访问。
- [可选项目](../../plugins/README.md#可选项目)按各自说明接入。供应用嵌入的 [Node 库](../testing/runtime.md#打包和消费-node-库)单独打包。

## 核对工作量与性能

用[性能分析与优化](../../.agents/skills/performance-optimization/SKILL.md)推导成本、选择对照并判断是否值得改动。JR 的命令与读数按路径查：[入口与重复调用](performance.md#入口与重复调用)、[准入与保存成本](performance.md#准入与保存成本)、[交接与绑定成本](performance.md#测量交接与绑定成本)。
