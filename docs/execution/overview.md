# 一次调用如何执行

按[示例说明](../../examples/README.md)准备完整的[笔记项目](../../examples/command-tree/jr.yaml)。进入 `examples/command-tree/`，比较两种调用：

```sh
jr notes count "Quick start"
global-jr run count.yaml
```

两条命令都把 `{text: "Quick start"}` 交给 [`count` 函数](../../examples/command-tree/text.mjs)。第一条直接打印 `11`，第二条返回 `[{"id":"default","result":11}]`。如果换目录后找不到命令或动作，分别检查下面两步。

## 从目录找到入口

**1. 谁提供命令？** `jr` 从工作目录向上找到最近的 `jr.yaml`。笔记项目没有指定 [`defaultCli`](../projects/commands.md#指定项目默认命令树)，所以要写根命令名 `notes`。`count <text>` 把参数解析成对象，交给该项目的 `$count`。

找不到项目时 `jr` 才用[全局环境](../installation/start.md#运行-jr)。找到项目但没有 `run` 时，改用 `global-jr run`。这里的 `global-jr` 选的是全局命令，不是全局动作。

**2. 请求里的动作在哪查？** `run` 和 `preview` 默认从工作目录向上找最近的项目，按该项目的依赖和锁解析 [`count.yaml`](../../examples/command-tree/count.yaml) 中的 `$count`。请求文件所在目录不参与项目查找，找不到动作也不会改查全局。要改用其他来源，在请求文件或动作名前放以下一项：

| 选项 | 动作来源 |
| --- | --- |
| `--project <目录>` | 指定目录的 `jr.yaml`，不向上查找 |
| `--global` | `JR_HOME/jr.yaml` |
| [`--config <文件>`](../projects/create.md#直接绑定模块) | 受信配置直接绑定的模块，不使用项目部署、`--version` 或 `--submit` |

回到含 `examples/` 的工作目录，显式选定项目：

```sh
global-jr run --project examples/command-tree examples/command-tree/count.yaml
```

结果仍为 `11`。`--project` 不改变请求文件的位置：如果只写 `count.yaml`，JR 会在工作目录而非笔记目录找文件。清单里的 `./text.mjs#count` 则[相对清单](../projects/create.md#路径与可见性)定位。

临时切换已安装的发行依赖，在请求文件前加 `--version 别名@精确版本`。

查询也要选对范围。在笔记目录里，`global-jr plugin list` 默认查全局，`global-jr plugin list --project .` 才查笔记项目。见[选择查询范围](../plugins/query.md#选择查询范围)。

### 从别名找到实现

在[跨项目示例](../../examples/plugin-package.md#从源码联调到插件包)中，使用方把 `lib` 的命令树挂成 `review check`。执行 `jr review check echo hi` 时，树中的 `$echo` 仍在提供方查找；使用方直接写请求时用 `$lib.echo`。该示例中的 `$lib` 是默认动作 `$lib.route` 的简写，不会启动 CLI 或解析终端输出。

在使用方目录运行 `global-jr project info lib --project .` 核对实际来源。路径引用跟随作者清单；`package` 绑定读取已安装的直接依赖；JR 发行依赖按使用方的 `jr.lock` 选版。查询和运行不代为安装，缺件时先[按来源恢复](../installation/start.md#安装项目)。

### 什么时候会读取其他项目

点名的结构化命令、它的帮助和 `plugin info` 从同一份声明定位。比如 `jr notes count --help` 读取 `notes` 的命令树，不导入计数函数；执行时才加载该函数。其他根命令若能按名称排除，就不必读取它们挂载的项目。[直接启动的脚本](../projects/commands.md#已有命令)自行处理帮助参数。

命令树要核对整棵树的别名、参数和帮助。整组引入命令时，还要核对所有可能提供同名命令的来源。

- 只查计数动作：`global-jr plugin info count --kind action --project .`。
- 列出全部公开入口：`global-jr plugin list --project .`。即使单个入口可用，完整枚举仍可能报告缺件、循环或名称冲突。

## 从请求得到结果

进入 `examples/command-tree/`。**预览和运行都会加载模块，只在受信项目上操作。** 两者都展开[引用、合并和批量输入](requests.md#引用与合并)。

1. 执行 `global-jr preview count.yaml`。在返回数组的第一项核对 `action: count` 和 `input: {text: "Quick start"}`。预览检查绑定、已知输入和调度约束，不调用动作函数或查重函数 `key`。
2. 执行 `global-jr run count.yaml`，核对 `[{"id":"default","result":11}]`。[槽位结果](../plugins/binding.md#嵌套调用与复用)和[回调实参](../plugins/binding.md#回调参数)要到执行时才有。

组合动作可以在声明的槽位里接收另一个动作。插件用 `ctx.get` 按需读取只读值，或用 `ctx.call` 发起调用。两个位置写了相同输入，默认仍是两次调用；插件可用 [`key` 声明哪些结果可以复用](../plugins/binding.md#嵌套调用与复用)。

## 选择运行方式

- **在终端取结果**：直绑动作的命令、YAML 组合和 `global-jr run` 默认[在本地调度](requests.md#调度)。命令沿用原输出格式，`run` 返回逐项结果。也可以[将原命令绑定到实例](#将原命令绑定到实例)。
- **在 Node 应用里连续调用**：用 [`createRuntime` 装配函数或 `openProject` 打开清单](../../packages/runtime/README.md)。`await jr.call(name, input)` 直接取业务值，结束后 `await jr.close()`。
- **交给服务，稍后查结果**：终端用 [`global-jr batch submit`](../hosting/batches.md#本机示例) 取回执，`batch wait` 等待原提交。项目用 [`request` 动作](../hosting/batch-actions.md)，需要等结果时传 `wait: true`。程序可用 [JS/TS](../plugins/runtime.md#在创建环境时选执行方) 或 [Python/Rust](../service/clients.md) 客户端的 `call` 等待业务值。

例如在[排序示例](../../examples/README.md#两个项目共用一次提交)的提交目录 `examples/service/` 运行 `global-jr run request.yaml`，本地执行 `$svc.request`，服务执行内层的 `$choose`。本地预览能检查外层输入，服务是否开放了 `choose` 需另查。

服务接管后，客户端停止等待不会取消任务。若不确定是否提交成功，先用 `query` 查原号，按[各项状态](../hosting/batches.md#根据回执继续)判断结果。

动作返回 Promise 不会让进程常驻。需要在客户端退出后继续发起新一轮请求，由部署方在服务端[启用规则](../hosting/events.md#自动触发)。

### 将原命令绑定到实例

本地执行时，直接调用 `$动作` 的命令、YAML 组合、`run` 和 `openProject` 都用当前环境的 `limits` 检查动作的 `uses`。例如 `limits: {cpu: 1}` 可容纳 1 份，申请 2 份的新任务在执行前失败。嵌套调用沿用父调用的额度归属、取消信号和只读约束。

要让两个项目沿用 `jr sample echo hi`，同时共享一个服务的额度，先在[受信实例](../service/instances.md)上[开放动作](../hosting/management.md#激活项目动作) `sharedCopy`，确认它接收 `{text: hi}`。

在两个项目各自的 `jr.yaml` 里加入以下绑定。例中的 `./copy.mjs` 代表原有动作的模块路径；已有 `exports` 时合并对应字段：

```yaml
exports:
  cli:
    sample:
      commands:
        echo <text>: {call: $copy}
  actions:
    copy: {module: ./copy.mjs, hosted: true}
deployment:
  copy: {action: sharedCopy}
```

- **选动作**：`deployment` 的键是当前动作环境中的名字（依赖动作含别名），`action` 是服务端名字。挂载来的命令按声明它的项目解析。绑定后只读该动作的声明，执行和计量都由服务负责。
- **选实例**：省略 `instance` 用已授权的 `default`，写 `{action: sharedCopy, instance: studio}` 只连 `studio`。可加 `version: "1.0.0"` 核对项目解析出的动作版本；服务端修订由部署方管理。
- **核对授权**：只使用受信清单。`hosted: true` 要求必须绑定；允许缺绑定时本地执行才省略它。已绑定但实例不可用、动作未开放或版本不符时直接报错。`preview` 不连接实例，服务是否就绪需另查。

**选择返回方式**：进入其中一个项目根目录，`jr sample echo hi` 会等待服务返回结果。若只想取回执，把 `run: {$copy: {text: hi}}` 存为 `request.yaml`，用下面两条命令提交一次、查一次。

示例使用 `default`；执行前换成实际实例名和本次唯一提交号，并保存两者。受理不明时只查原单。

```sh
global-jr run --submit --id order-1 request.yaml
global-jr batch status --instance default order-1
```

`--id` 须配合 `--submit`。后者只接受一个已绑定动作的 `run`（可用字符串简写），不接受 `variants`、`tasks` 或 `schedule`。跨进程只传 JSON 值，不能转交本地槽位调用或回调。组合中的托管调用各自提交；要保留调用关系就整体部署组合，要统一调度和回执用 [`batch submit`](../hosting/batches.md#本机示例)。

独立程序中已编译的固定组合不重读项目部署。独立应用要按清单选择执行方，用 [`openProject`](../../packages/runtime/README.md#选择执行环境)。

### 重复调用会复用什么

`openProject` 打开根清单，第一次调用某个动作时才沿别名查找实现。同一环境内，并发首调共用一次加载；后续调用复用绑定和已编译的契约。输入、槽位、回调实参和权限仍逐次检查。没有共享键时，连续两次 `jr.call("count", { text: "hello" })` 会执行两次函数。

入口模块首次加载失败，修复后可以在同一环境重试。改清单、换项目或换锁后重新打开环境。关闭环境不会清空 Node 的模块缓存；同一路径替换已成功导入的代码时，使用新进程。托管环境按来源选择[重新接入项目](../service/attachments.md#选择实现与换版)或[切换配置中的绑定](../hosting/management.md#切换新提交的绑定)，旧提交按原绑定恢复。
