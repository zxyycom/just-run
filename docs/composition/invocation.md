# 一次调用如何执行

在笔记目录运行 `global-jr run count.yaml`，全局环境提供 `run`，笔记项目提供 `count`。沿这次调用看[从哪里找动作](#从目录找到入口)、[谁来执行](#选择运行方式)、[从哪里读结果](#从请求得到结果)。

按[示例说明](../../examples/README.md)准备 `jr`、`global-jr` 和完整的 `examples/command-tree/` 副本。**预览和运行都可能加载模块，只对受信来源操作。** 进入副本，先看[请求文件](../../examples/command-tree/count.yaml)：

```yaml
run: {$count: {text: "Quick start"}}
```

## 从目录找到入口

1. **找命令**：[启动器](../../plugins/launcher/README.md#确认用的是哪一份-jr)让 `global-jr` 直接选全局命令。换成 `jr` 时，从工作目录向上找最近的 `jr.yaml`，找不到项目才用全局环境。[笔记清单](../../examples/command-tree/jr.yaml)有 `notes`，没有 `run`。
2. **找动作**：[Local](../../plugins/local/README.md) 的 `run` 和 `preview` 默认从工作目录向上找最近的清单。这里的 `exports.actions.count` 用 `./text.mjs#count` 指向清单旁的 [`count` 函数](../../examples/command-tree/text.mjs)。缺少动作时不会改查全局。
3. **核对输入**：执行 `global-jr show count --kind action --in .`，确认 `provider` 是 `notebook`，输入是含非空字符串 `text` 的对象。省略 `--in .` 会[查全局](../../plugins/manager/docs/query.md#选择查询范围)。

换到含 `examples/` 的目录，`--in` 只选动作来源，请求文件仍相对工作目录：

```sh
global-jr run --in examples/command-tree examples/command-tree/count.yaml
```

返回数组首项的 `result` 是 `11`。要用全局动作、换依赖版本或直接试模块，见 Local 的[来源与输入选项](../../plugins/local/README.md#选择动作来源和输入)和[直接绑定模块](../../plugins/local/README.md#直接绑定模块)。

### 从别名找到实现

[编辑器示例](../../examples/README.md#再给书目工具提供命令)把笔记项目取名为 `book`，将它的 `notes` [挂载](commands.md#组合已有命令)为 `length`。

- 从编辑器运行 `jr length count "Quick start"`，命令树里的 `$count` 仍在笔记项目解析。
- 从编辑器写请求，改用 `$book.count`。笔记项目把 `count` 声明为 [`defaultAction`](manifest.md#公开入口与依赖)，所以也能写 `$book`。这两种写法都直接调用动作，不启动命令。

在编辑器目录用 `global-jr deps book --in .` 核对来源。路径引用跟随作者清单，`package` 查已安装的直接依赖，JR 发行依赖按使用方的 `jr.lock` 选版。查询和运行不会代为安装，缺件时先[按来源恢复](../../plugins/install/docs/dependencies.md#恢复已有依赖)。

### 什么时候会读取其他项目

`jr notes count --help` 和 `show` 读取声明，不导入计数函数。[直接启动的脚本](commands.md#已有命令)则自行处理帮助参数。

JR 会核对选中命令树的别名、参数和帮助，跳过能按根命令名排除的其他挂载。整组引入命令时，还要检查所有可能提供同名命令的来源。

因此，即使单查 `count` 成功，用 `global-jr show --in .` 列出全部公开入口时仍可能遇到缺件、循环或名称冲突。

## 选择运行方式

回到笔记目录。原清单没有为 `count` 指定服务，以下三种方式都在本地执行同一动作：

| 要完成的任务 | 入口 | 从哪里取结果 |
| --- | --- | --- |
| 在终端数标题字符 | `jr notes count "Quick start"`，未指定 [`defaultCli`](commands.md#指定默认命令树) 时要写 `notes` | 命令按 `count <text>` 组装对象，直接输出 `11` |
| 执行请求文件 | `global-jr run count.yaml` | 返回数组，按项名 `id` 取 `result` |
| 在 Node 应用里多次调用 | 用 [`const jr = await openActions("./jr.yaml")`](../../plugins/runtime/README.md#按声明调用动作) 打开清单 | `await jr.call("count", {text: "Quick start"})` 返回 `11`。可[复用环境](../../plugins/runtime/README.md#重复调用会复用什么)，用完后 `await jr.close()` |

直接调用 `$动作` 的命令、YAML 组合、`run` 和 `openActions` 在本地都按当前环境的 `limits` 检查动作的 `uses`。例如 `limits: {cpu: 1}` 容不下申请两份的新任务。请求还可[限制本批用量](../../plugins/execution/docs/scheduling.md#限制本批用量)。

应用已有函数时可直接[用代码装配](../../plugins/runtime/README.md#调用本地函数)。[编入独立程序的固定组合](../../plugins/build/docs/composition.md)不重读项目部署；需要按清单切换执行方时用 `openActions`。

### 将原命令绑定到实例

要让多个项目沿用各自的命令和请求，共享一个服务的额度，先确认[受信实例](../../plugins/service/docs/operations/instances.md)已[开放动作](../../plugins/service/docs/operations/management.md#激活项目动作)。例如 `sharedCount` 与笔记动作一样接收 `{text: "Quick start"}` 并返回整数。

只在准备托管的笔记项目副本中，给 `jr.yaml` 加上顶层 [`deployment`](manifest.md#服务与部署)：

```yaml
deployment:
  count: {action: sharedCount}
```

- **选动作**：键是当前动作环境中的名字。上例适用于笔记项目；编辑器直接请求 `$book.count` 时在编辑器中绑定 `book.count`。挂载的命令仍看声明它的项目。
- **选实例**：省略 `instance` 用已授权的 `default`，写 `{action: sharedCount, instance: studio}` 只连 `studio`。实例不可用或动作未开放时，不回退到本地。
- **核对版本**：部署项可加 `version: "1.0.0"` 核对项目解析出的动作版本，不符即报错。服务端实现的修订由部署方管理。
- **要求托管**：在动作声明的 `module` 旁写 [`hosted: true`](../../plugins/actions/docs/contracts.md#动作字段)，缺绑定就报错。允许缺绑定时在本地执行才省略它。

绑定后只读本地动作声明，由服务执行和计量。跨进程只传 JSON 值，不能转交本地槽位调用或回调。组合中的托管调用各自提交；要保留内部调用关系就整体部署组合，要统一调度和回执就[整批提交](../../plugins/service/docs/requests/batches.md#提交新批次)。

## 从请求得到结果

在未修改的 `examples/command-tree/` 副本中，先预览再运行：

```sh
global-jr preview count.yaml
global-jr run count.yaml
```

预览首项应为 `action: count`、`input: {text: "Quick start"}`。运行返回 `[{"id":"default","result":11}]`。输入不符时，先查[请求如何展开](../../plugins/dsl/docs/requests.md#引用与合并)和[预览能检查什么](../../plugins/local/README.md#核对预览和运行结果)。

如果已绑定实例，`preview` 不连接服务，`run` 和原命令都等待服务返回业务值。只想取回执，改用 [`run --submit`](../../plugins/local/README.md#提交单个托管动作)。不要为获取回执再执行一次同一任务。

**直接调用服务**时，使用服务端开放的名字。终端用 [`batch submit` 和 `batch wait`](../../plugins/service/docs/requests/batches.md#本机示例)，程序可用 [Node](../../plugins/runtime/README.md#连接服务) 或 [Python、Rust](../../plugins/service/docs/clients/python-rust.md) 客户端的 `call` 等业务值。

**在请求中调用服务**时，注意区分两层结果。[排序示例](../../examples/README.md#两个项目共用一次提交)在本地执行 [`$svc.request`](../../plugins/service/docs/requests/actions.md)，服务执行内层 `$choose`。本地预览只检查外层。
即使写了 `wait: true`，外层 `result` 也是回执。确认 `items[0].status` 为 `done` 后才取 `items[0].result`。

服务接管后，停止等待不取消任务。受理不明时，连回原服务[按原号查询](../../plugins/service/docs/requests/batches.md#根据回执继续)。[重新接入项目](../../plugins/service/docs/operations/attachments.md#选择实现与换版)或[切换服务绑定](../../plugins/service/docs/operations/management.md#切换新提交的绑定)影响新提交，旧提交按原绑定恢复。

动作返回 Promise 不会让进程常驻。要在客户端退出后发起新一轮请求，由部署方在服务端[启用触发规则](../../plugins/service/docs/operations/events.md#自动触发)。
