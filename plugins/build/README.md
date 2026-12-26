# 从源码构建独立命令或可组合的包

要让用户直接用 Node 运行命令，选 [`build`](docs/artifacts.md#分发命令树)。要让其他项目重新挂载命令树、组合动作或导入 Node 库，选 [`pack`](docs/package.md)。

这里是源码包 `@just-run/build` 和 [`jr-build` 清单](jr.yaml)。完整安装目录的 `plugins/build/jr.yaml` 是 [`jr-builder`](../distribution/README.md)，还可制作离线安装包。

## 在 Node 中只构建一条命令

准备 Node.js 24.18+ 和 Bun。调用方通过[同版源码链接](../../docs/development/setup.md#单独消费源码入口)引入 `@just-run/build`，各包按各自的锁恢复依赖。构建可能执行资源准备代码，只处理受信项目。

在能解析该包的工作目录中，将[笔记示例](../../examples/command-tree/jr.yaml)所在目录复制为 `notebook/`。把下面的代码保存为 `make.mjs`，选用新的输出目录 `bin/`：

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

按[库示例](docs/package.md#交付-node-库)声明 `package.json` 的导出。准备 pnpm 和 tar，编译时另需 Bun。

用 `await artifact({ target: "pack", directory: "./lib" })` 生成压缩包，结果的 `path` 指向 `.tgz`。只要模块目录和类型声明时，用 [`buildLibrary`](docs/package.md#在-node-中调用构建插件)。

## 在 Node 中准备发行

构建前可从 `@just-run/build/imports` 导入 [`imports`](docs/imports.md) 查模块依赖，从 `@just-run/build/version` 导入 [`version`](docs/versions.md) 核对同版组件。参数与对应的随版动作相同。

构建后从 `@just-run/build/release` 导入 `publishFeed` [写入本地发行源](docs/artifacts.md#写入本地发行源)。笔记示例传 `{ directory: "./notebook", dir: result.path, feed: "./feed" }`。

只交付附件时用同一模块的 [`checksums`](docs/artifacts.md#生成和复核附件摘要)。

## 在 JR 中使用

本目录的清单公开 `build`、`pack`、`publish` 三个命令，支持[作者请求](docs/artifacts.md#作者请求与内置实现)。

清单只公开一个动作 `build`。绑定为 `builder` 后，给 `$builder.build` 传与 `artifact` 相同的[构建参数](docs/artifacts.md#从源码构建或制包)，直接执行内置目标 `build`（默认）或 `pack`。
