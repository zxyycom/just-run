# 一次调用如何执行

在笔记目录运行 `global-jr run count.yaml` 时，全局环境提供 `run`，笔记项目提供 `count`。要判断结果来自哪里，先找命令和动作，再看动作在[本地执行](#选择运行方式)还是[交给实例](#将原命令绑定到实例)。

## 从目录找到入口

按[笔记示例](../../examples/command-tree/README.md)准备 `jr`、`global-jr` 和完整的 `examples/command-tree/` 副本。进入副本，对照[清单](../../examples/command-tree/jr.yaml)和[请求](../../examples/command-tree/count.yaml)：

1. **找命令**：[启动器](../../plugins/launcher/README.md#确认用的是哪一份-jr)让 `global-jr` 直接选全局环境。用 `jr` 则先找最近的项目。这里有 `notes`，没有 `run`，所以用 `global-jr run`。
2. **找动作**：[Local](../../plugins/local/README.md#选择动作来源和输入) 默认从工作目录向上找最近的 `jr.yaml`。本例的 `$count` 由 `exports.actions.count` 绑定到清单旁的 [`text.mjs#count`](../../examples/command-tree/text.mjs)。缺少动作时不改查全局。
3. **核对声明**：执行 `global-jr show count --kind action --in .`，确认 `provider` 是 `notebook`，输入是含非空字符串 `text` 的对象。省略 `--in .` 会[查全局](../../plugins/manager/docs/query.md#选择查询范围)。

在其他目录运行时，`--in` 只选动作来源，请求文件仍相对工作目录。完整对照见[从副本外运行计数请求](../../plugins/local/README.md#同名动作两种输入)。

### 从别名找到实现

[编辑器](../../examples/command-tree/README.md#再给书目工具提供命令)给笔记项目取名 `book`，将 `notes` [挂载](commands.md#组合已有命令)为 `length`。两条调用路径的名字来自不同清单：

- 运行 `jr length count "Quick start"`，树里的 `$count` 仍在笔记项目解析。
- 在编辑器写请求，用 `$book.count`。提供方指定了[默认动作](exports.md#包依赖与默认动作)，所以也能写 `$book`。

在编辑器目录用 `global-jr deps book --in .` 核对实际来源和版本。不同[依赖声明](manifest.md#运行依赖与作者命令)选用源码、包或发行锁，缺件时先[按来源恢复](../../plugins/install/docs/dependencies.md#恢复已有依赖)。

### 什么时候会读取其他项目

用 `show --kind action` 查动作时可跳过无关命令。查命令时，JR 核对所选树的参数和帮助；整组挂载还要检查可能提供同名命令的来源。

即使单查 `count` 成功，用 `global-jr show --in .` 列出全部入口时仍可能遇到缺件、循环或名称冲突。

`show` 和 `jr notes count --help` 都不导入计数函数。[直接启动的脚本](commands.md#已有命令)则自行处理帮助参数。

## 选择运行方式

在未修改的笔记副本中，以下入口都在本地执行 `count`。**预览和执行都可能加载模块，只用受信项目。**

| 任务 | 入口 | 从哪里取结果 |
| --- | --- | --- |
| 在终端数标题字符 | `jr notes count "Quick start"` | 命令把参数组成对象，直接输出 `11` |
| 执行请求文件 | `global-jr run count.yaml` | 从[返回数组](#从请求得到结果)按项名 `id` 取 `result` |
| 在 Node 应用中多次调用 | 另装 Runtime，用 [`const jr = await openActions("./jr.yaml")`](../../plugins/runtime/README.md#按声明调用动作) 打开清单 | `await jr.call("count", {text: "Quick start"})` 返回 `11`。用完[关闭环境](../../plugins/runtime/README.md#重复调用会复用什么)（`await jr.close()`） |

命令、YAML 组合、`run` 和 `openActions` 调用本地动作时，按执行环境的 `limits` 检查动作的 `uses`。请求还可[限制本批用量](../../plugins/execution/docs/scheduling.md#限制本批用量)。

应用已有函数时可直接[用代码装配](../../plugins/runtime/README.md#调用本地函数)。[编入独立程序的固定组合](../../plugins/build/docs/composition.md)不重读项目部署；需要按清单切换执行方时用 `openActions`。

## 从请求得到结果

在受信、未修改的笔记副本中，先预览再运行：

```sh
global-jr preview count.yaml
global-jr run count.yaml
```

预览首项应为 `action: count`、`input: {text: "Quick start"}`。运行返回 `[{"id":"default","result":11}]`。输入不符时，查[请求如何展开](../../plugins/dsl/docs/requests.md#引用与合并)和[预览能检查什么](../../plugins/local/README.md#核对预览和运行结果)。

若动作已绑定实例，`preview` 不连接服务。`run` 和原命令默认等服务返回业务值。要在断线后续查，先保存实例名和唯一提交号，按[回执方式](#从服务取回执)提交一次。不要为了获取回执重复执行任务。

## 将原命令绑定到实例

多个项目要沿用原命令、共享服务额度时，先[核实目标和访问权限](../../plugins/service/docs/requests/batches.md#准备与连接)，确认部署方已[开放契约匹配的动作](../../plugins/service/docs/operations/management.md#激活项目动作)。

本例假定 `default` 上的 `sharedCount` 接收 `{text: "Quick start"}` 并返回整数。只在准备托管的笔记副本中，给 `jr.yaml` 加上顶层 `deployment`：

```yaml
deployment:
  count: {action: sharedCount}
```

- **选绑定**：键是当前环境中实际调用的动作名，不带 `$`。挂载的笔记命令仍看笔记清单。编辑器直接请求 `$book.count` 时，在编辑器里绑定 `book.count`；改用 `$book` 时则绑定 `book`。
- **选实例**：省略 `instance` 用 `default`，指定 `instance: studio` 只连 `studio`。连接可能[按配置启动实例](../../plugins/service/docs/operations/instances.md#选择与启停)；实例或动作不可用时不回退到本地。
- **核对版本**：加 `version: "1.0.0"` 核对项目解析出的动作版本，不符即报错。服务端实现修订由部署方管理。
- **要求托管**：若缺少绑定也必须拒绝本地执行，在动作声明的 `module` 旁写 [`hosted: true`](../../plugins/actions/docs/contracts.md#动作字段)。

命中绑定后，本地只读该动作的声明，由服务执行和计量。跨进程只传 JSON 值，不能转交本地槽位调用或回调。组合中的托管调用各自提交；要保留内部调用关系就整体部署组合。

## 从服务取回执

直接调用服务时，使用服务端开放的动作名。程序只需等业务值时，可用 [Node](../../plugins/runtime/README.md#连接服务) 或 [Python、Rust](../../plugins/service/docs/clients/python-rust.md) 客户端的 `call`。需要回执时按提交方式选入口：

| 目标 | 入口和结果 |
| --- | --- |
| 按清单绑定提交单个动作 | 用 [`run --submit`](../../plugins/local/README.md#提交单个托管动作) 直接取服务回执 |
| 整批提交、统一调度 | 用 [`batch submit` 和 `batch wait`](../../plugins/service/docs/requests/batches.md#提交新批次) 提交和等待同一批次 |
| 在本地请求中调用服务 | [排序示例](../../examples/service/README.md)在本地执行 [`$svc.request`](../../plugins/service/docs/requests/actions.md)，服务执行内层 `$choose`。本地预览只查外层；即使 `wait: true`，外层 `result` 也是服务回执 |

取业务值前，先在回执的 `items` 中找到对应项，确认 `status` 为 `done`，再读该项的 `result`。

服务接管后，停止等待不取消任务。受理不明时，回原服务[按原号查询](../../plugins/service/docs/requests/batches.md#根据回执继续)。

[切换服务绑定](tools.md#托管动作换版)影响新提交，旧提交按原绑定恢复。要在客户端退出后发起新一轮请求，由部署方在服务端[启用触发规则](../../plugins/service/docs/operations/events.md#自动触发)。
