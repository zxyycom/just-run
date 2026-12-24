# 定制独立命令的启动方式

一般命令树直接[构建并试跑](build.md#分发命令树)。要改变默认启动逻辑，用 `buildRuntime`；多个命令共用一个文件时，核对[入口选择](#输出文件与入口选择)。需要在子进程中运行内部模块时，用 [`buildWorkers`](#随命令交付子进程入口)。

## 运行时与启动参数

普通命令树使用默认运行时。需要自定义时，在顶层 `buildRuntime` 下用已导出的命令树名称作键。[JR 根清单](../../jr.yaml)的两个导出都引用 `$/defs/cli`，启动时只区分 `options.environment`。以下是相关片段：

```yaml
defaultCli: jr
defs:
  runtime:
    file: just-run.min.mjs
    module: ./plugins/build/standalone.ts
    start: ./plugins/build/start.ts
buildRuntime:
  jr:
    $merge: [$/defs/runtime, {options: {environment: nearest}}]
  global-jr:
    $merge: [$/defs/runtime, {options: {environment: global}}]
```

`module` 和 `start` 都指向本地 JS/TS 文件，相对路径以清单所在目录为准。只指定 `module` 时可将整项简写为路径。

- `module` 指定[运行时](../../plugins/build/standalone.ts)，导出 `runCommand`、`runAction`、`runFixed` 和 `writeTerminal`。构建插件将运行时打包进制品，供后续构建使用。
- 省略 `start` 时，制品直接把命令行参数交给命令树并输出终端结果。指定后，启动模块须具名导出 `start(defaultCommand, options)`，自行处理参数和输出。`await defaultCommand(args)` 接收字符串数组，返回含 `stdout`、`stderr` 和 `exitCode` 的结果。多个入口共用制品且包含默认入口时，可从 `defaultCommand.defaultCli` 读取默认入口名。
- `options` 是可选的 JSON 对象，只有指定 `start` 才能填写。填写时作为第二个参数传给启动函数，省略时只传 `defaultCommand`。上例的 [JR 启动模块](../../plugins/build/start.ts)按 `environment` 选择最近项目（`nearest`）或全局环境（`global`），并把选择传给管理命令。
- `file` 是可选的输出文件名，须以 `.mjs` 结尾且不含目录。JR 在 `defs.runtime.file` 中声明一次，[构建请求](../../requests/build.yaml)直接沿用。[从作者目录安装](../installation/releases.md#从作者目录安装)使用内置构建插件，也只打包一次。

定制分派时，`runCommand(name, spec, args, invoke)` 通过 `invoke(target, input, cli)` 交付[调用上下文](../../plugins/cli/README.md#读取调用上下文)。本地函数和命名动作由 `runAction(action, input, registry, limits, cli)` 执行，固定组合由 `runFixed` 执行。

用独立的 JR 构建其他项目仍需 Bun 和目标项目的源码依赖。

### 输出文件与入口选择

默认构建按 `buildRuntime.<命令>.file` 确定输出名，省略时用 `<命令>.mjs`。公开的 `builder.build` 用 `entries` 选择入口，文件名仍由清单决定。JR 根清单的[自举请求](../../requests/build.yaml)使用内部动作 `$pack`；它可接受 `cli` 文件名映射，与公开动作及交付 `.tgz` 的 `global-jr pack` 不同。

多个命令树导出指向同一文件时，展开后的命令树、调用目标的绑定、运行时 `module` 和启动模块 `start` 都必须相同，只有启动参数 `options` 可以不同。显式指定同名文件也要满足这些条件。

共享文件启动时按 `JR_INVOKED_AS` 选择本文件对应的公开命令名，传入该命令的启动参数。未设置时使用清单的 `defaultCli`。显式指定的名称不属于本组，或未指定名称且本组没有可用的 `defaultCli`，都拒绝启动。文件名不参与选择。只包含一个命令树入口的制品仍可改名后直接运行，无需设置 `defaultCli`。

## 随命令交付子进程入口

由声明命令的项目用 `buildWorkers` 指定子进程入口。例如，JR 源码的 `plugins/just-run/service/jr.yaml` 声明了 `buildWorkers: {service: ./child.ts}`。调用方只需挂载所需的命令树；把 `batch` 挂载为 `jobs` 后，独立的 `jobs submit --start --config service.yaml …` 也能启动服务。

构建插件按命令树中每个调用目标的声明项目收集入口。同名入口须指向同一文件。子进程通过 IPC 启动同一制品时，用 `--jr-worker <入口名>` 选择模块，后接该模块需要的参数。普通调用仍进入公开命令树。

JR 的单文件 `just-run.min.mjs` 可直接运行 `serve`、`service`、`batch` 和 `execution`。要在项目中引用服务动作，从完整发行版一起复制 `plugins/just-run/service/` 下的 `jr.yaml` 和 `actions.mjs`。这份清单只导出[提交与查询](../hosting/batches.md#用动作提交和查询)和[执行控制与续查](../hosting/executions.md#程序入口)动作，不能用于挂载命令树；再次打包可能被[静态加载检查](resources.md#模块与资源定位)拒绝。

只需部分入口或明确精简可选回调时，使用[结构化构建动作](build.md#在请求中选择构建目标)。输出仍需随带 `build.json` 指定的资源；精简选择不会把必需依赖变成外部依赖。
