# 准备 JR 源码环境

在 JR 仓库根目录[恢复主线依赖](#从本仓运行)。只维护单个扩展时，按[插件目录](#维护独立插件)准备环境。要在别处使用同版源码，先看[如何链接源码包](#单独消费源码入口)。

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

`setup:dev` 按锁恢复根包和[默认开发清单](../../scripts/dev-plugins.json)中的插件。清单服务于主线构建、测试和基准；用户安装的内容由[交付选择](../../plugins/build/package.md#选择入口和内联库)决定。

`check` 应返回 `ok: true`，`entry` 指向本仓的[源码入口](../../plugins/launcher/main.ts)；`--help` 应列出 JR 命令。

要换目录试源码，在仓库根按[临时使用两个命令](../installation/start.md#临时使用两个命令)定义会话函数，把第一行的 `just-run.min.mjs` 换成 `plugins/launcher/main.ts`。

进入 `examples/command-tree/`，用 `jr notes --help` 看项目命令，用 `global-jr check` 核对入口仍指向本仓。

准备好环境后，按[测试策略](../testing/strategy.md#选择检查)选择检查，或[独立构建 JR](build.md#独立构建-just-run)。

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

## 单独消费源码入口

先看插件的 `package.json`。本地 `link:` 只连接目录，不会为目标目录安装依赖。复制同版源码时保留相对布局，移除旧链接，在每个有锁的包里按锁恢复。
例如[独立笔记命令](../../plugins/cli/examples/command-tree/standalone.md)只需 CLI 源码包，既不需要仓库根依赖，也不需要调度内核。

按[入口依赖图](composition.md)选能力。使用需要可选依赖的入口时，须让**实际导入它的包**能解析该依赖，包括标为可选的 peer。升级旧调用方见[源码导入和参数](composition.md#更新源码导入和参数)。

从所需的能力开始，查看各包的使用前提：

- 解析声明和请求：[DSL](../../plugins/dsl/README.md)、[Contracts](../../plugins/contracts/README.md)、[Schema](../../plugins/schema/README.md) 和 [Declarations](../../plugins/declarations/README.md)。
- 调用命令和动作：[CLI](../../plugins/cli/README.md)、[本地动作](../../plugins/actions/README.md)、[执行](../../plugins/execution/README.md)、[本地请求](../../plugins/local/README.md)、[原生进程](../../plugins/native-process/README.md)。
- 应用接入：[管理命令](../../plugins/manager/README.md#选择入口)、[启动器](../../plugins/launcher/README.md)、[设置](../../plugins/settings/development.md)、[Runtime](../../plugins/runtime/README.md) 和[本地附件](../../plugins/inputs/README.md)。

例如，只按地址连接时按[独立客户端](../../plugins/service/remote/README.md)的锁准备依赖。要连服务端一起恢复，用 [Service](../../plugins/service/README.md) 的工作区锁。

在 JR 源码检出中用 `bun run setup:dev` 恢复上述开发链接。只在各包运行 `pnpm install --prod` 会省略用于提供这些 peer 的开发依赖，不能据此启动完整 JR。
消费[交付库和插件包](../../plugins/build/package.md)时以交付清单为准，不要把源码目录的链接带到目标机。隔离复验的目录布局、输入和结果见[入口独立性调查](../records/investigations/261226-verify-plugin-independence.md)。

## 跨仓协作

提交场景或已有改动、回复使用方和判断能否关闭 Issue 或 PR，见[跨仓贡献指南](contributing.md)。业务项目日常使用稳定版；联调时用独立入口和 `JR_HOME` [试用开发制品](local-trial.md)，保留全局安装和项目锁定的版本。
