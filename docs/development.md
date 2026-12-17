# 开发与验证 Just Run

## 从本仓运行

准备 Node.js 24.18+ 和 pnpm。首次获取源码时一并取回调度内核：

```sh
git clone --recurse-submodules https://github.com/zxyycom/just-run.git
cd just-run
```

已有检出或切换版本后，在仓库根运行 `git submodule update --init --recursive`。在根目录用 `pnpm install --frozen-lockfile` 恢复依赖，运行 `node src/cli.ts --help` 查看帮助。

**在当前会话使用两个入口**：`node src/cli.ts` 和 `node dist/just-run.min.mjs` 都按[根清单](../jr.yaml)的 `defaultCli: jr` 启动。设 `JR_INVOKED_AS=global-jr` 时，两者都使用 `buildRuntime.global-jr.options` 中的启动参数。

在仓库根打开 PowerShell 7.4+，粘贴以下定义。若使用[独立文件](distribution.md#独立构建-just-run)，把第一行的 `./src/cli.ts` 换成 `./dist/just-run.min.mjs` 或实际路径。函数保留入口文件的绝对路径，切换目录后仍以当前目录为工作目录，只在调用期间设置入口名。

```powershell
$jrEntry = (Resolve-Path ./src/cli.ts).Path
function Invoke-JrEntry($name) {
  $previous = $env:JR_INVOKED_AS
  try {
    $env:JR_INVOKED_AS = $name
    node $jrEntry @args
  } finally { $env:JR_INVOKED_AS = $previous }
}
function jr { Invoke-JrEntry jr @args }
function global-jr { Invoke-JrEntry global-jr @args }
```

在同一会话验证[笔记项目](../examples/command-tree/jr.yaml)：

```powershell
Push-Location examples/command-tree
try {
  global-jr plugin list --project .
  jr notes count "Quick start"
  global-jr run count.yaml
} finally { Pop-Location }
```

列表应有命令 `notes` 和动作 `count`，后两条分别输出 `11` 和 `[{"id":"default","result":11}]`。要继续[根教程](../README.md#运行第一个动作)，在同一会话重新进入 `examples/command-tree`。给 PowerShell 函数传字面量 `--` 时写成 `'--'`。

下文的 `node src/cli.ts …` 均从仓库根执行。

## 维护根清单

[package.json](../package.json) 管理 Node 依赖和开发脚本。修改 `jr` 命令时按以下步骤核对：

1. [根清单](../jr.yaml)的 `exports.cli.jr` 和 `exports.cli.global-jr` 都引用 `$/defs/cli`。`defs.cli.commands` 合并[项目管理](../plugins/just-run/project/jr.yaml)、[构建发布](../plugins/build/jr.yaml)、[本地执行](../plugins/just-run/local/jr.yaml)和[调度服务](../plugins/just-run/service/jr.yaml)的命令。签名、帮助和动作绑定由提供命令的项目维护。
2. 在仓库根运行 `node src/cli.ts run --help` 核对本地执行项目的签名。用 `node src/cli.ts project inspect plugins/just-run/local/jr.yaml` 查看该项目的[声明](projects.md#读取展开后的清单)。命令动作接收具名字段；根转发用 `argv: true` 保留原始参数。
3. 顶层 `commands` 选择[构建](../requests/build.yaml)和[发布](../requests/publish.yaml)请求；请求用到的开发依赖在 `devPlugins` 声明。共享文件名由 `defs.runtime.file` 指定。交付前[重新构建](distribution.md#独立构建-just-run)，按[安装示例](installation.md#构建并安装-jr)核对同一个文件在同一目录下的两种管理范围。

### 维护随版 Skill

命令作用域、插件调用或请求语法变化时，同步更新 [Just Run Skill](../skills/just-run/SKILL.md)。在空目录用示例文件验证命令、单次请求和批量请求，最后按组合示例验证嵌套调用。[skill 命令](../plugins/just-run/skill.ts)在源码中读取该文件，在[独立文件](distribution.md#获取随版-skill)中读取构建时内嵌的原文。`node workflows/build.ts` 核对两轮构建后的输出与原文逐字一致。

## 维护与复跑

用 `pnpm run check` 检查类型。构建还需 Bun，`bun run build` 默认输出到 `dist/`。要使用独立目录，在仓库根运行 `node src/cli.ts build <输出目录>`。按任务选择工作流：

| 核对什么 | 从仓库根目录运行 |
| --- | --- |
| 挂载的声明是否同时控制源码和独立命令 | [`node workflows/root-manifest.ts`](../workflows/root-manifest.ts)（需要 Bun），在临时副本中更换绑定和选项名，对比两种入口的行为与帮助 |
| 跨项目挂载、环境与版本选择 | [`node workflows/mounts.ts`](../workflows/mounts.ts) · [`node workflows/environment.ts`](../workflows/environment.ts)（需要 Bun） · [`node workflows/versions.ts`](../workflows/versions.ts) |
| 模板、调用快照与进程内调度 | [`node workflows/local.ts`](../workflows/local.ts) · [`node workflows/scheduled.ts`](../workflows/scheduled.ts) |
| 清单、作用域、版本与选源 | [`node workflows/project.ts`](../workflows/project.ts) · [`node workflows/install.ts`](../workflows/install.ts) · [`node workflows/sources.ts`](../workflows/sources.ts) |
| 清单引用、命令树与单文件命令 | [`node workflows/manifest-dsl.ts`](../workflows/manifest-dsl.ts) · [`node workflows/command-tree.ts`](../workflows/command-tree.ts) · [`node workflows/structured-cli.ts`](../workflows/structured-cli.ts)（需要 Bun） |
| 项目与插件查询、制品复用、路径设置 | [`node workflows/discovery.ts`](../workflows/discovery.ts) · [`node workflows/artifact-store.ts`](../workflows/artifact-store.ts) · [`node workflows/setup.ts`](../workflows/setup.ts)（临时配置文件） |
| 安装作者项目、组合请求中的 CLI 动作 | [`node workflows/install-author.ts`](../workflows/install-author.ts) · [`node workflows/cli-plugin.ts`](../workflows/cli-plugin.ts) |
| 两轮自构建、发布与首装 | [`node workflows/build.ts`](../workflows/build.ts) · [`node workflows/release.ts`](../workflows/release.ts) · 构建后运行 [`node workflows/bootstrap.ts <输出目录>`](../workflows/bootstrap.ts) |
| 组合运行与[独立打包](distribution.md#把固定组合打包成独立入口) | [`node workflows/composition.ts`](../workflows/composition.ts) · [`node workflows/build-composition.ts`](../workflows/build-composition.ts) |
| 回调与外部工具 | [`node workflows/declarations.ts`](../workflows/declarations.ts) · [mdpeek 对照](../examples/mdpeek/README.md) · [Decision 查询](../examples/decision/README.md) |
| Generate 安装与离线交付 | [`node workflows/generate-project.ts`](../workflows/generate-project.ts) 单独构建并安装 Generate；[托管交付](../examples/README.md#组合交付和接入工具)用 [`node workflows/delivery.ts <输出目录>`](../workflows/delivery.ts)，传入含 `just-run.min.mjs` 的构建目录。两者都需要 Bun |
| 服务回执与中断恢复 | [`node workflows/service.ts`](../workflows/service.ts) · [`node workflows/project-host.ts`](../workflows/project-host.ts)（需要 Bun） |

设计取舍与复核依据见[候选决策与选型调查](records.md)。
