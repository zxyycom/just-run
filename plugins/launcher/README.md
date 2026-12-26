# 选择项目命令或全局命令

`jr` 和 `global-jr` 共用一个启动器。它决定去哪里找命令，不替命令选择操作对象。已有[独立命令](../../docs/distribution/build.md#分发命令树)时，直接用 Node 运行它的 `.mjs` 即可。

## 确认用的是哪一份 JR

准备 Node.js 24.18+，按[安装说明](../../docs/installation/start.md#临时使用两个命令)准备两个命令。使用[源码入口](../../docs/development/guide.md#从本仓运行)时，改用 `plugins/launcher/main.ts` 作为会话函数的入口。

进入[笔记示例](../../examples/command-tree/jr.yaml)所在目录，比较：

```sh
jr notes count "Quick start"
global-jr check
```

- `jr` 从工作目录向上找最近的 `jr.yaml`，这里由笔记项目提供 `notes`，输出 `11`。只有找不到项目才用全局环境；在这里运行 `jr check` 会报找不到命令。
- `global-jr` 直接选全局环境。默认的 `check` 返回 `ok: true`、Node 版本 `node` 和要求 `required`。核对 `entry` 指向源码入口还是 `just-run.min.mjs`。

完整安装时，`check` 的 `readme` 指向随版说明；只有单文件时没有该字段。

要验证命令与动作来源的区别，运行 `global-jr run count.yaml`。全局提供 `run`，仍由[笔记项目提供动作](../../docs/execution/overview.md#从目录找到入口)，回执首项的 `result` 为 `11`。

## 在 Node 中选择启动方式

以下包名指[同版源码链接](../../docs/development/guide.md#单独消费源码入口)。恢复各包依赖后，用 `runEnvironment` 取得命令树的终端结果。例如在能解析该包的笔记项目副本中运行以下 ES 模块：

```js
import { runEnvironment } from "@just-run/launcher";

const fallback = async () => ({ stdout: "", stderr: "没有全局命令\n", exitCode: 1 });
const result = await runEnvironment(["notes", "count", "Quick start"], "nearest", fallback);
console.log(result.exitCode, result.stdout.trim()); // 0 11
```

`nearest` 对应 `jr`，`global` 对应 `global-jr`。选到全局环境后，若没有全局清单或清单未定义命令，才调用 `fallback(args)`。独立脚本直接继承标准流，输出不在返回值里。

## 让源码和制品共用启动策略

启动源码时，从 `@just-run/launcher/source` 导入 `startSource`。用 `await startSource(file)` 指定宿主清单路径；省略时从启动器包的上级目录向上查找。

源码入口和[共用一个文件的命令](../../docs/distribution/standalone.md#输出文件与入口选择)按 `JR_INVOKED_AS` 选择 `buildRuntime` 中的启动参数，未指定时用 `defaultCli`。改文件名不会切换入口。

按 [JR 的示例](../../docs/distribution/standalone.md#示例jr-如何共用一个文件)填写本地文件路径：`module` 指向命令运行时，`start` 指向 `@just-run/launcher` 的根入口。省略 `start` 时，制品直接运行命令树。

启动器的 `start` 读取进程参数，按 `options.environment`（`nearest` 或 `global`）分派并写出终端结果。挂载 [`check`](jr.yaml) 时还需提供 `options.node` 版本范围。
