# 按清单或配置运行本地请求

用 `global-jr preview` 核对[请求](../dsl/docs/requests.md)中的动作和输入，再用 `global-jr run` 取结果。通常在本地执行；项目已把动作交给服务时，也可以[只取提交回执](#提交单个托管动作)。

**预览也会加载本地模块，可能运行模块顶层代码。只使用受信的清单、配置和实现。** 只想查公开声明时用 [`show`](../manager/docs/query.md#选择查询范围)。

## 选择动作来源和输入

[准备 `global-jr`](../../docs/composition/tools.md#运行-jr) 后，用 `preview [选项] <target> [input]` 或 `run [选项] <target> [input]`。`global-jr` 选择全局命令，动作来源另选：

| 选项（至多选一项） | 去哪里找动作 |
| --- | --- |
| 省略 | 从工作目录向上找最近的 `jr.yaml`。找不到清单或动作就报错，不改查全局 |
| `--in <目录>` | 只读指定目录的 `jr.yaml`，不向上查找 |
| `--global` | 使用 `JR_HOME/jr.yaml` 中的动作 |
| [`--config <文件>`](#直接绑定模块) | 从本地配置直接加载模块，不查项目清单 |

按清单调用时，沿用所选项目的依赖和锁。要[临时试用已下载的发行版](../install/docs/releases.md#临时试用)，加 `--version 别名@精确版本`；只有一个项目依赖时可省略 `别名@`。

**选项都放在 `target` 前。** [位置参数的数量](../inputs/docs/request-files.md#路径与标准输入)决定如何读取输入：

- 一个参数是请求文件名，`-` 表示从标准输入读取整份请求。文件相对工作目录定位，`--in` 不切换目录。
- 两个参数是动作名（不带 `$`）和原样字符串。例如 `count -` 把字符串 `"-"` 交给 `count`。要传对象、数组或数字，用请求文件或标准输入。

## 同名动作，两种输入

按[示例说明](../../examples/README.md)复制完整的 `examples/command-tree/`。从含 `examples/` 的工作目录运行：

```sh
global-jr preview --in examples/command-tree examples/command-tree/count.yaml
global-jr run --in examples/command-tree examples/command-tree/count.yaml
```

[这份请求](../../examples/command-tree/count.yaml)的预览首项是 `action: count`、`input: {text: "Quick start"}`，运行返回 `[{"id":"default","result":11}]`。

[笔记清单](../../examples/command-tree/jr.yaml)的 `count` 接收对象。把请求文件名换成 `count hello` 会因输入是字符串而被拒绝。

### 直接绑定模块

只想试模块时，用 `--config` 指定[本地配置文件](../dsl/docs/requests.md#文件格式)。它只接受非空的 `plugins` 映射和可选的 [`limits`](../execution/docs/scheduling.md#限制本批用量)。每个动作填模块路径或[带 `module` 的对象](../actions/docs/contracts.md#不用项目清单时)，模块路径相对配置文件。

即使只调用一个动作，Local 也会加载配置中的全部模块，不读取项目部署。`--config` 不能与 `--in`、`--global`、`--version` 或 `--submit` 同用。

注意区分：`batch submit --config` 指定的是[服务配置](../service/docs/requests/batches.md#准备与连接)。

按[示例说明](../../examples/README.md)复制 [`examples/local.yaml`](../../examples/local.yaml) 和整个 `examples/plugins/`，保留相对路径。确认这些模块受信后，在含 `examples/` 的工作目录运行：

```sh
global-jr preview --config examples/local.yaml count hello
global-jr run --config examples/local.yaml count hello
```

这次 `count` 绑定的是[字符串计数函数](../../examples/plugins/count.mjs)。预览首项显示 `action: count`、`input: hello`，运行返回 `[{"id":"default","result":5}]`。

## 核对预览和运行结果

- `preview` 返回展开后的任务数组，按 `id` 核对 `action`、`input` 和[输入来源 `sources`](../dsl/docs/requests.md#同一动作的多组输入)。预览检查绑定、已知输入和[调度约束](../execution/docs/scheduling.md#限制本批用量)，不调用动作函数或查重函数 `key`，也不连接部署实例。
- 预览中的 [`unverifiedCallbacks`](../actions/docs/binding.md#可选回调缺包时) 标出因可选包缺席而未验证的回调。插件执行时才会[取用槽位或传入回调实参](../execution/docs/context.md#调用其他动作)，这些值要到那时才能校验。
- `run` 默认等动作返回，成功时输出 `{id, result}` 组成的数组。请求有[同批前置关系](../execution/docs/scheduling.md#同批前置关系)时，本地只能预览，要执行请整批提交给服务。

## 提交单个托管动作

`run --submit` 按项目的 [`deployment` 绑定](../../docs/composition/invocation.md#将原命令绑定到实例)选择实例和服务端动作，返回服务回执，不等待业务结果。

- 只接受已绑定到实例的单项 `run`，也可用动作名加字符串简写。不接受 `variants`、`tasks`、`schedule` 或 `--config`。`preview` 不支持提交。
- `--id` 只与 `--submit` 一起使用，省略时自动生成。为便于断线续查，提交前选定并保存[唯一提交号](../service/docs/requests/batches.md#提交新批次)和实际实例名。

例如，确认已授权的 `default` 实例开放了接收 `{text: "Quick start"}` 的 `sharedCount`。
在笔记项目副本的 `jr.yaml` 顶层写 `deployment: {count: {action: sharedCount}}`。

进入该副本，把两处 `count-1` 换成选好的提交号，用 [`count.yaml`](../../examples/command-tree/count.yaml) 提交一次、查询一次：

```sh
global-jr run --submit --id count-1 count.yaml
global-jr batch status --instance default count-1
```

核对回执的 `id` 和 `status`。只有 `items[0].status` 为 `done` 才取 `items[0].result`。受理不明时先[回原实例按原号查询](../service/docs/requests/batches.md#根据回执继续)，不要换号重投。

## 在请求或 Node 中复用

[Local 源码清单](jr.yaml)公开 `preview` 和 `run` 两个动作。按 [JR 根清单](../../jr.yaml)的方式把它绑定为 `local` 后，可从含 `examples/` 的目录发出请求：

```yaml
run: {$local.run: {config: examples/local.yaml, target: count, input: hello}}
```

这两个动作都返回 `{stdout, stderr, exitCode}`。用外层 `run` 执行时，从首项的 `result` 取得这个对象。先检查 `exitCode`，为 `0` 时解析 `stdout`，否则查看 `stderr`。

在 Node.js 24.18+ 中，把 `@just-run/local` 链接到[同版源码](../../docs/development/setup.md#单独消费源码入口)的 `plugins/local`。按使用的能力准备依赖：

- 主入口需要 Local 能导入 `@just-run/cli` 和 `@just-run/inputs`，DSL 能导入 `@just-run/execution/policy`。
- 绑定[原生程序](../native-process/README.md)时，Local 还需 `@just-run/native-process/binding`；连接部署实例时需要 `@just-run/runtime/service`。
- 使用 `limits`、`schedule` 或动作的 `uses` 时，按[源码环境说明](../../docs/development/setup.md#从本仓运行)准备调度内核。

导出的 `run` 和 `preview` 函数接收与动作相同的参数对象，直接返回终端结果。用上面的配置，在同一工作目录运行以下 ES 模块：

```js
import { run } from "@just-run/local";

const reply = await run({ config: "examples/local.yaml", target: "count", input: "hello" });
if (reply.exitCode !== 0) throw new Error(reply.stderr);
console.log(JSON.parse(reply.stdout)[0].result); // 5
```
