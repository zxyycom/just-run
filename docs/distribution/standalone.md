# 定制独立命令的启动方式

一般命令树直接[构建并试跑](build.md#分发命令树)。要改变默认启动逻辑，用 `buildRuntime`；多个命令共用一个文件时，核对[入口选择](#输出文件与入口选择)。需要在子进程中运行内部模块时，用 [`buildWorkers`](#随命令交付子进程入口)。

## 运行时与启动参数

在顶层 `buildRuntime` 下用已导出的命令树名称作键。只指定 `module` 时可将整项简写为路径。

`module` 和 `start` 指向本地 JS/TS 文件。直接写相对路径时从清单目录定位；[引用其他文件的值](../projects/manifest.md#复用声明)时从提供该路径的文件所在目录定位。

- `module` 指定运行时，导出 `runCommand`、`runAction`、`runFixed` 和 `writeTerminal`。
- 省略 `start` 时，制品直接把命令行参数交给命令树并输出终端结果。指定后，启动模块须具名导出 `start(defaultCommand, options)`，自行处理参数和输出。

  `await defaultCommand(args)` 接收字符串数组，返回含 `stdout`、`stderr` 和 `exitCode` 的结果。
- `options` 是可选的 JSON 对象，只有指定 `start` 才能填写。填写时作为第二个参数传给启动函数，省略时只传 `defaultCommand`。

定制分派时，`runCommand(name, spec, args, invoke)` 通过 `invoke(target, input, cli)` 交付[调用上下文](../../plugins/cli/inputs.md#读取调用上下文)。

模块目标由命令直接调用所选函数。命名动作由 `runAction(action, input, registry, limits, cli)` 执行，固定组合由 `runFixed` 执行。

### 输出文件与入口选择

用 `buildRuntime.<命令>.file` 指定文件名，须以 `.mjs` 结尾且不含目录，默认 `<命令>.mjs`。

只交付部分入口时，在[构建动作](build.md#在请求中选择构建目标)中设置 `entries`；所选入口仍按清单命名。交付时连同 `build.json` 记录的资源一起复制。

多个命令树导出指向同一文件时，展开后的命令树、调用目标的绑定、运行时 `module` 和启动模块 `start` 都必须相同，只有启动参数 `options` 可以不同。显式指定同名文件也要满足这些条件。

共享文件启动时按 `JR_INVOKED_AS` 选择本文件对应的公开命令名，传入该命令的启动参数。未设置时使用清单的 `defaultCli`。显式指定的名称不属于本组，或未指定名称且本组没有可用的 `defaultCli`，都拒绝启动。

本组包含默认入口时，启动函数可从 `defaultCommand.defaultCli` 读取它的名称。文件名不参与选择。只包含一个命令树入口的制品仍可改名后直接运行，无需设置 `defaultCli`。

### 示例：JR 如何共用一个文件

[JR 根清单](../../jr.yaml)把同一棵 `$/defs/cli` 导出为 `jr` 和 `global-jr`。两者都引用 `$/defs/runtime`，从插件的包清单读取公开入口：

```yaml
defs:
  runtime:
    file: just-run.min.mjs
    module: ./plugins/build/package.json#/exports/.~1standalone
    start: ./plugins/launcher/package.json#/exports/.
```

指针里的 `~1` 表示键名中的 `/`。`module` 取[构建插件](../../plugins/build/package.json)的 `./standalone`，`start` 取[启动插件](../../plugins/launcher/package.json)的 `.`。提供方移动实现时只需更新自己的导出。

两个入口只有 `options.environment` 不同：

| 入口 | 传给启动模块的 `environment` | 命令来源 |
| --- | --- | --- |
| `jr`（默认） | `nearest` | 最近项目，找不到项目才用全局 |
| `global-jr` | `global` | 全局环境 |

两者还从 `./package.json#/engines/node` 取 `options.node`，供 [`check`](../installation/start.md#检查运行环境) 核对宿主版本。环境选择和版本检查是 JR 自己的启动策略，其他项目按自己的 `start` 约定传参。

在 JR 源码根运行 `global-jr inspect ./jr.yaml`，对照展开后的 `buildRuntime` 核对两组参数。

[默认构建](build.md#构建与发布)和[从作者目录安装](../installation/releases.md#从作者目录安装)都会把这两个入口打包为一个文件。用独立的 JR 构建其他项目仍需 Bun 和目标项目的源码依赖。

## 随命令交付子进程入口

由声明命令的项目用 `buildWorkers` 指定子进程入口。例如，JR 源码的 `plugins/service/jr.yaml` 声明了 `buildWorkers: {service: ./child.ts}`。

调用方只需挂载所需的命令树；把 `batch` 挂载为 `jobs` 后，独立的 `jobs submit --start --config service.yaml …` 也能启动服务。

构建插件按命令树中每个调用目标的声明项目收集入口。同名入口须指向同一文件。子进程通过 IPC 启动同一制品时，用 `--jr-worker <入口名>` 选择模块，后接该模块需要的参数。普通调用仍进入公开命令树。

JR 的单文件 `just-run.min.mjs` 可直接运行 `serve`、`service`、`batch` 和 `execution`。

要在项目中引用服务动作，从完整发行版一起复制 `plugins/just-run/service/` 下的 `jr.yaml` 和 `actions.mjs`。

这份清单只导出[提交与查询](../hosting/batch-actions.md)和[执行控制与续查](../hosting/executions.md#程序入口)动作，不能用于挂载命令树；再次打包可能被[静态加载检查](resources.md#模块与资源定位)拒绝。
