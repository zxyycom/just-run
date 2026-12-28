# 从源码构建独立命令或可组合的包

要让用户直接用 Node 运行命令，选 [`build`](docs/artifacts.md#分发命令树)。要让其他项目重新挂载命令树、组合动作或导入 Node 库，选 [`pack`](docs/package.md)。

这里是源码包 `@just-run/build` 和 [`jr-build` 清单](jr.yaml)。完整安装目录的 `plugins/build/jr.yaml` 是 [`jr-builder`](../distribution/README.md)，还可制作离线安装包。

## 在 Node 中只构建一条命令

准备 Node.js 24.18+ 和 Bun。按[同版源码布局](../../docs/development/setup.md#单独消费源码入口)链接 `@just-run/build`，各包按锁恢复依赖。普通构建无需 Distribution 或 Delivery。构建可能执行资源准备代码，只处理受信项目。

各包分别用 `--prod` 安装后，按构建内容补齐可选链接：

- **普通脚本**：让 Declarations 能解析 `@just-run/cli`，[CLI](../cli/README.md#在-node-中选源码入口) 能解析 `@just-run/contracts`。无需调度内核。
- **下例的命令树**：还要从源码编译[默认运行时](standalone.ts)。让 CLI 能解析 `@just-run/execution`，并按[仓库布局](../../docs/development/setup.md#从本仓运行)保留同版 `vendor/scheduler-core/`。接收方运行编好的命令只需 Node。

在能解析 `@just-run/build` 的工作目录中，将[笔记示例](../../examples/command-tree/jr.yaml)所在目录复制为 `notebook/`。把下面的代码保存为 `make.mjs`，选用新的输出目录 `bin/`：

```js
import { artifact } from "@just-run/build/artifact";

const result = await artifact({
  directory: "./notebook",
  out: "./bin",
  entries: { cli: ["notes"] },
});
console.log(result.target, result.path, result.files);
```

运行 `node make.mjs`，应看到 `build`、输出目录的绝对路径和 `notes.mjs`。再运行 `node bin/notes.mjs count "Quick start"`，应输出 `11`。

本例可单独交付 `notes.mjs`。有[随附资源](docs/resources.md)时，按 `build.json` 的记录一起复制。

独立命令树默认直接运行。要[定制启动方式](docs/standalone.md#运行时与启动参数)，用 `@just-run/build/standalone` 提供命令运行时；按工作目录选择项目时，再接入[启动器](../launcher/README.md#让源码和制品共用启动策略)。

## 交付 Node 库

按[库示例](docs/package.md#交付-node-库)声明 `package.json` 的导出。制包使用 pnpm，按[制包环境](docs/package.md#准备制包环境)核对工作区、`publishConfig` 和编译所需的工具。

用 `await artifact({ target: "pack", directory: "./lib" })` 生成压缩包，结果的 `path` 指向 `.tgz`。只要模块目录和类型声明时，用 [`buildLibrary`](docs/package.md#在-node-中调用构建插件)。

## 在 Node 中准备发行

构建前可从 `@just-run/build/imports` 导入 [`imports`](docs/imports.md) 查模块依赖，从 `@just-run/build/version` 导入 [`version`](docs/versions.md) 核对同版组件。参数与对应的随版动作相同。

构建后从 `@just-run/build/release` 导入 `publishFeed` [写入本地发行源](docs/artifacts.md#写入本地发行源)。笔记示例传 `{ directory: "./notebook", dir: result.path, feed: "./feed" }`。

只交付附件时用同一模块的 [`checksums`](docs/artifacts.md#生成和复核附件摘要)。

## 在 JR 中使用

本目录的清单公开 `build`、`pack`、`publish` 三个命令，支持[作者请求](docs/artifacts.md#作者请求与内置实现)。
执行作者请求或[资源生成动作](docs/resources.md)会加载 Build 声明的 Local 和 Execution，单独构建普通脚本、复制静态资源时不加载。执行作者请求或构建[组合请求](docs/composition.md)时，还要让 DSL 能解析 `@just-run/execution/policy`。

清单只公开一个动作 `build`。绑定为 `builder` 后，给 `$builder.build` 传与 `artifact` 相同的[构建参数](docs/artifacts.md#从源码构建或制包)，直接执行内置目标 `build`（默认）或 `pack`。需要 `bundle` 时用 [Distribution](../distribution/README.md#仅限源码开发)。
