# 一次调用如何执行

在[笔记项目](../examples/command-tree/jr.yaml)中，`jr notes count "Quick start"` 和 [`global-jr run count.yaml`](../examples/command-tree/count.yaml) 都调用 [`count` 函数](../examples/command-tree/text.mjs)。前者直接打印 `11`，后者把结果和项名放在一起，便于批量处理。

## 从目录找到入口

先选**命令**，再看它如何取**动作**。在 `examples/command-tree/` 中：

| 调用 | 谁提供命令 | 谁提供动作 |
| --- | --- | --- |
| `jr notes count "Quick start"` | 最近的 `jr.yaml` 导出 `notes` | `count <text>` 的目标 `$count` 由声明这条命令的笔记项目提供 |
| `global-jr run count.yaml` | [全局环境](installation.md#运行-jr)提供 `run` | `run` 默认从工作目录向上找最近的 `jr.yaml`，在该项目中解析请求里的 `$count` |

只有找不到项目时，`jr` 才选全局环境。选中项目后，有 [`defaultCli`](projects.md#指定项目默认命令树) 就把参数交给指定的命令树，否则按命令名查找。笔记项目没有指定默认树，所以要写 `jr notes count "Quick start"`。项目里缺少命令时，可用 `global-jr` 显式调用全局工具。

`plugin list` 等管理命令沿用[入口选定的环境](installation.md#安装项目)。`run` 和 `preview` 默认从工作目录找最近的项目，找不到或缺少动作就报错。可在请求文件或动作名前指定一个来源：

- `--project <目录>`：只读该目录的 `jr.yaml`。在 JR 仓库根运行 `global-jr run --project examples/command-tree examples/command-tree/count.yaml`，应得到 `[{"id":"default","result":11}]`。
- `--global`：读 `JR_HOME/jr.yaml` 的动作。使用全局命令不等于选择全局动作。两个项目即使动作同名，也各自按依赖和锁解析；可加 `--version 别名@精确版本` 临时选版。
- [`--config <文件>`](projects.md#直接绑定模块)：直接绑定受信模块，不读项目部署，不能同时选版。

`count.yaml` 相对工作目录读取，`./text.mjs#count` 相对清单定位。从另一个项目运行同一份请求可能选中另一组动作。用 [`global-jr project inspect`](projects.md#读取展开后的清单) 查看工作目录对应的声明。

- **命令**：`exports.cli.notes` 中的签名 `count <text>` 把参数转成 `{text: "Quick start"}`。`jr notes count --help` 只显示[这一级的帮助](../plugins/cli/README.md)。
- **动作**：请求 `run: {$count: {text: "Quick start"}}` 直接提供同一份输入。`exports.actions.count` 把动作绑定到函数，并声明输入与结果的约束。

### 从别名找到实现

在[跨项目示例](../examples/README.md#从源码联调到插件包)中，`jr review check echo hi` 把 `lib` 的命令树挂成 `review check`。树中的 `$echo` 仍在提供方查找；使用方直接写请求时用 `$lib.echo`。请求中的 `$lib` 则选提供方的 `defaultAction`，不会启动 CLI 或解析终端输出。

在使用方目录运行 `global-jr project info lib --project .` 核对实际来源。路径引用跟随作者清单；`package` 绑定读取已安装的直接依赖；JR 发行依赖按使用方的 `jr.lock` 选版。查询和运行不代为安装，缺件时先[按来源恢复](installation.md#安装项目)。

### 什么时候会读取其他项目

点名的结构化命令、它的帮助和 `plugin info` 从同一份声明定位。比如 `jr notes count --help` 读取 `notes` 的命令树，不导入计数函数；执行时才加载该函数。其他根命令若能按名称排除，就不必读取它们挂载的项目。[直接启动的脚本](projects.md#已有命令)自行处理帮助参数。

选中的命令树可能挂载多个提供方，整棵树都要检查别名、参数和帮助。整组引入命令时还要核对所有可能提供同名命令的来源。只查计数动作可用 `global-jr plugin info count --kind action --project .`；要列出**全部公开命令和动作**，用 `global-jr plugin list --project .`。单个入口可用时，完整枚举仍可能报告缺件、循环或名称冲突。

## 从请求得到结果

在笔记目录执行 `global-jr preview count.yaml`，先核对 `action: count`、`input: {text: "Quick start"}`，再用 `global-jr run count.yaml` 执行。两者都会加载模块，只在受信项目上操作。两者都解析 [`$ref` 和 `$merge`](request-syntax.md#引用与合并)，按 `variants` 或 `tasks` 展开各项。

请求文件可以包含多个任务。只给一个动作传字符串时，也可用[快捷调用](request-syntax.md#单次调用)。

- **查看输入**：`preview` 核对动作绑定、已知输入和调度约束，返回任务数组，不调用动作函数或查重函数 `key`。[槽位结果](plugins.md#嵌套调用与复用)和[回调实参](plugins.md#回调参数)要等执行时才有。要核对服务将开放哪些动作和规则，用另一条命令 [`service manage preview-attach`](attachments.md#试跑余额提醒)。
- **取得结果**：`run` 返回 `[{"id":"default","result":11}]`。只用 `run` 且未声明 `variants` 时，项名为 `default`。

组合动作可以在声明的槽位里接收另一个动作。插件用 `ctx.get` 按需读取只读值，或用 `ctx.call` 发起调用。两个位置写了相同输入，默认仍是两次调用；插件可用 [`key` 声明哪些结果可以复用](plugins.md#嵌套调用与复用)。

## 选择运行方式

先选**谁负责执行**，再选**调用方等到什么时候**。例如，关掉终端后还要继续处理，就交给服务。想马上看到这批的结果，也可以留在终端等待同一份提交。

| 执行方 | 当前入口 | 何时返回 |
| --- | --- | --- |
| 项目选择 | 直绑命令、YAML 和 `global-jr run` 默认在当前进程执行，可在[请求中限制本地资源占用](request-syntax.md#调度) | 命令按原格式输出；`run` 返回逐项结果，单项托管可加 `--submit` 先取回执 |
| Node 应用进程 | [JS/TS 本地库](../packages/runtime/README.md)用 `createRuntime` 装配函数，或用 `openProject` 打开清单 | `await jr.call(name, input)` 直接取业务值。可连续调用，结束后 `await jr.close()` |
| 常驻服务 | 终端用 [`global-jr batch submit`](hosting.md#本机示例)，项目用 [`request` 动作](hosting.md#用动作提交和查询)，程序用 [JS/TS](plugins.md#在创建环境时选执行方) 或 [Python/Rust](clients.md) 客户端 | `submit` 先取回执，`batch wait` 等待原提交。`request` 动作可传 `wait: true`；程序用 `call` 等待业务值 |

例如在[排序示例](../examples/README.md#两个项目共用一次提交)运行 `global-jr run request.yaml`，本地执行 `$svc.request`，服务执行内层的 `$choose`。本地预览不能证明服务上有这个动作。服务接管后，即使客户端停止等待也不会取消任务。换个项目用 `query` 查原号，按[各项状态](hosting.md#根据回执继续)判断结果。

动作返回 Promise 不会让进程常驻。需要在客户端退出后继续发起新一轮请求，由部署方在服务端[启用规则](hosting.md#自动触发)。

### 将原命令绑定到实例

项目的 `limits` 提供进程内容量。直绑 `$动作`、YAML、`run` 和 `openProject().call()` 都按同一规则检查 `uses`。例如 `limits: {cpu: 1}` 时，申请 1 可以执行，申请 2 的新任务在业务开始前失败。单独声明 `uses` 不会连接服务。嵌套组合沿用父调用的资源归属、取消信号和只读约束。

需要跨 CLI 共享额度、复用实例或让服务接管工作时，部署方先在[受信实例](instances.md)上[开放对应动作](hosting.md#激活项目动作)，再在**动作环境的清单**里逐项绑定。例如两个项目都保留原来的 `jr sample echo hi`，各自的 `jr.yaml` 写：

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

这里 `copy` 是项目动作，`sharedCopy` 是服务开放的名字，接收 `{text: hi}`。省略 `instance` 用已授权的 `default`；改为 `{action: sharedCopy, instance: studio}` 只连 `studio`。绑定使用所选环境的动作名（含依赖别名），不会搜索其他项目。可加 `version: "1.0.0"` 限制**项目解析出的动作版本**；服务端实际修订由部署方在实例上管理，客户端不按同名猜测版本。

有绑定时只读取项目声明，不导入该动作的本地实现。实际额度由服务端声明和调度，不重复扣本地额度。`hosted: true` 用于禁止缺少部署时本地执行；可本地运行的动作省略它。实例不可用、动作未开放、版本不符都直接报错。`preview` 不连接服务，不能证明远端已开放。只在受信项目使用部署声明。这些规则适用于 JR 读取项目清单时；已编译进其他独立程序的固定组合不会重读项目部署，独立应用需要通过 [`openProject`](../packages/runtime/README.md#选择执行环境) 选择项目。

默认等待业务值；`global-jr run --submit --id order-1 request.yaml` 只接受一个已绑定的 `run`，返回服务回执。先保存目标和唯一提交号，受理不明用 `global-jr batch status --instance default order-1` 查原单，勿重新提交。服务调用按 JSON 值交接，不传本地槽位调用。组合内每个托管动作是单独的提交；需要服务整体调度、保留调用关系或统一回执时，部署整个组合或用 [`batch submit`](hosting.md#本机示例)。

### 重复调用会复用什么

`openProject` 打开根清单，第一次调用某个动作时才沿别名查找实现。同一环境内，并发首调共用一次加载；后续调用复用绑定和已编译的契约。输入、槽位、回调实参和权限仍逐次检查。没有共享键时，连续两次 `jr.call("count", { text: "hello" })` 会执行两次函数。

入口模块首次加载失败，修复后可以在同一环境重试。改清单、换项目或换锁后重新打开环境。关闭环境不会清空 Node 的模块缓存；同一路径替换已成功导入的代码时，使用新进程。托管环境按来源选择[重新接入项目](attachments.md#选择实现与换版)或[切换配置中的绑定](hosting.md#切换新提交的绑定)，旧提交按原绑定恢复。
