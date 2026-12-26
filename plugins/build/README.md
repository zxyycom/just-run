# 从源码构建独立命令或可组合的包

要让用户直接用 Node 运行命令，选 `build`。要让其他项目重新挂载命令树、组合动作或导入 Node 库，选 `pack`。

这里是源码中的 [jr-build](jr.yaml)。完整安装目录的 `plugins/build/jr.yaml` 来自 [distribution](../distribution/README.md)，还可制作离线安装包、核对版本和生成附件摘要。

## 在 Node 中只构建一条命令

准备 Node.js 24.18+ 和 Bun。调用方通过[同版源码链接](../../docs/development/guide.md#单独消费源码入口)引入 `@just-run/build`，各包按各自的锁恢复依赖。构建可能执行资源准备代码，只处理受信项目。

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

本例可单独交付 `notes.mjs`。有[随附资源](../../docs/distribution/resources.md)时，按 `build.json` 的记录一起复制。

要[发布到本地发行源](../../docs/distribution/build.md#写入本地发行源)，从 `@just-run/build/release` 导入 `publishFeed`。本例传 `{ directory: "./notebook", dir: result.path, feed: "./feed" }`。

## 交付 Node 库

在库的 `package.json` 声明包名、精确版本和模块导出。为 `.ts`、`.mts` 入口生成声明时另备 [TypeScript 7](../../docs/distribution/package.md#交付-node-库)。

- **压缩包**：准备 pnpm 和 tar，用 `await artifact({ target: "pack", directory: "./lib" })`，结果的 `path` 指向 `.tgz`。
- **模块和类型声明**：从 `@just-run/build/library` 导入 [`buildLibrary`](../../docs/distribution/package.md#在-node-中调用构建插件)。所选导出须直接指向 `.ts` 或 `.mts`，`directory` 和空输出目录 `out` 都用绝对路径。

## 在 JR 中使用

在作者目录用 [`global-jr build` 和 `global-jr publish`](../../docs/distribution/build.md#构建与发布) 构建并发布到本地，或用 [`global-jr pack`](../../docs/distribution/package.md) 制包。这三个命令优先执行项目的同名作者请求。

[本目录的清单](jr.yaml)只公开一个动作 `build`。将清单绑定为 `builder` 后，给 `$builder.build` 传入与 `artifact` 相同的[构建参数](../../docs/distribution/build.md#在请求中选择构建目标)，直接执行内置目标 `build`（默认）或 `pack`。

独立命令树默认直接运行。需要[定制启动方式](../../docs/distribution/standalone.md#运行时与启动参数)时，`@just-run/build/standalone` 提供命令运行时，按工作目录选择项目则用[启动器](../launcher/README.md)。
