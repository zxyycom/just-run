# 按清单或配置运行本地请求

用 `preview` 检查[请求](../dsl/requests.md)选中了哪个动作、传了什么值，再用 `run` 取结果。两者都会加载模块，只使用受信的清单和配置。预览不调用动作函数或查重函数 `key`。

## 同名动作，两种输入

按[示例说明](../../examples/README.md)准备 `global-jr` 和 `examples/command-tree/`、`examples/local.yaml`、`examples/plugins/`。从含 `examples/` 的目录运行：

```sh
global-jr preview --in examples/command-tree examples/command-tree/count.yaml
global-jr run --in examples/command-tree examples/command-tree/count.yaml
global-jr run --config examples/local.yaml count hello
```

- `--in` 选择[笔记清单](../../examples/command-tree/jr.yaml)。预览首项的 `action` 为 `count`，`input` 为 `{text: "Quick start"}`。运行得到 `[{"id":"default","result":11}]`。
- `--config` 用[本地配置](../../docs/projects/create.md#直接绑定模块)直接绑定模块。这份配置的 `count` 接收字符串 `hello`，所以结果为 `[{"id":"default","result":5}]`。把同一字符串传给笔记动作会被拒绝。

## 选择动作来源和输入

1. 默认从工作目录向上找最近的 `jr.yaml`。`global-jr` 只选择全局命令，要[改选动作来源](../../docs/execution/overview.md#从目录找到入口)，用 `--in`、`--global` 或 `--config` 中的一项。
2. 把选项放在目标前，再传[请求文件、标准输入或原样字符串](../inputs/request-files.md#路径与标准输入)。请求文件相对工作目录定位，`--in` 不会切换目录。
3. 要给一批任务[限制用量](../execution/scheduling.md#限制本批用量)，先预览再执行。有[同批前置关系](../execution/scheduling.md#同批前置关系)时，本地只能预览。

清单里的 `deployment` 可以把动作交给服务执行。只想取回执时，用 [`run --submit` 提交单个已绑定的托管动作](../../docs/execution/overview.md#将原命令绑定到实例)，不能搭配 `schedule` 或 `--config`。

## 在请求或 Node 中复用

[源码清单](jr.yaml)还公开了 `preview`、`run` 两个动作。像 [JR 根清单](../../jr.yaml)一样把它绑定为 `local`，在上面的工作目录发出请求：

```yaml
run: {$local.run: {config: examples/local.yaml, target: count, input: hello}}
```

两种动作都返回 `{ stdout, stderr, exitCode }`。上例在外层首项的 `result` 中取得它。先检查 `exitCode`，为 `0` 时解析 `stdout` 得到计数结果数组，否则查看 `stderr`。

在 Node.js 24.18+ 中，把 `@just-run/local` 链接到[同版源码](../../docs/development/setup.md#单独消费源码入口)的 `plugins/local`。
主入口要能解析 `@just-run/cli` 和 `@just-run/inputs`，DSL 也要能解析 `@just-run/execution/policy`。
绑定[原生程序](../native-process/README.md)时，Local 还要能导入 `@just-run/native-process/binding`。

导出的 `run`、`preview` 函数接收和动作一样的参数对象，直接返回终端结果。在同一工作目录试运行：

```js
import { run } from "@just-run/local";

const reply = await run({ config: "examples/local.yaml", target: "count", input: "hello" });
if (reply.exitCode !== 0) throw new Error(reply.stderr);
console.log(JSON.parse(reply.stdout)[0].result); // 5
```
