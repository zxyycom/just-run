# 一次调用如何执行

在[笔记项目](../examples/command-tree/jr.yaml)中，`jr notes count "Quick start"` 和 [`global-jr run count.yaml`](../examples/command-tree/count.yaml) 都调用 [`count` 函数](../examples/command-tree/text.mjs)。前者直接打印 `11`，后者把结果和项名放在一起，便于批量处理。

## 从目录找到入口

先选**命令**，再看它如何取**动作**。在 `examples/command-tree/` 中：

| 调用 | 谁提供命令 | 谁提供动作 |
| --- | --- | --- |
| `jr notes count "Quick start"` | 最近的 `jr.yaml` 导出 `notes` | `count <text>` 的目标 `$count` 由声明这条命令的笔记项目提供 |
| `global-jr run count.yaml` | [全局环境](installation.md#运行-jr)提供 `run` | `run` 默认从工作目录向上找最近的 `jr.yaml`，在该项目中解析请求里的 `$count` |

只有找不到项目时，`jr` 才选全局环境。选中项目后，有 [`defaultCli`](projects.md#指定项目默认命令树) 就把参数交给指定的命令树，否则按命令名查找。笔记项目没有指定默认树，所以要写 `jr notes count "Quick start"`。项目里缺少命令时，可用 `global-jr` 显式调用全局工具。

`plugin list` 等管理命令沿用[入口选定的环境](installation.md#安装项目)，可用 `--project` 指定目标。本地 `run` 和 `preview` 则根据工作目录查找动作，没有项目时需要[指定配置](projects.md#直接绑定模块)。

`count.yaml` 相对工作目录读取，`./text.mjs#count` 相对清单定位。从另一个项目运行同一份请求可能选中另一组动作。用 [`global-jr project inspect`](projects.md#读取展开后的清单) 查看工作目录对应的声明。

- **命令**：`exports.cli.notes` 中的签名 `count <text>` 把参数转成 `{text: "Quick start"}`。`jr notes count --help` 只显示[这一级的帮助](../plugins/cli/README.md)。
- **动作**：请求 `run: {$count: {text: "Quick start"}}` 直接提供同一份输入。`exports.actions.count` 把动作绑定到函数，并声明输入与结果的约束。

### 从别名找到实现

在[跨项目示例](../examples/README.md#从源码联调到插件包)中，`jr review check echo hi` 把 `lib` 的命令树挂成 `review check`。树中的 `$echo` 仍在提供方查找；使用方直接写请求时用 `$lib.echo`。请求中的 `$lib` 则选提供方的 `defaultAction`，不会启动 CLI 或解析终端输出。

在使用方目录运行 `global-jr project info lib --project .` 核对实际来源。路径引用跟随作者清单；`package` 绑定读取已安装的直接依赖；JR 发行依赖按使用方的 `jr.lock` 选版。查询和运行不代为安装，缺件时先[按来源恢复](installation.md#安装项目)。

## 从请求得到结果

`global-jr preview` 和 `global-jr run` 都会加载项目模块并展开请求。请使用受信的项目。两条命令都会解析 [`$ref` 和 `$merge`](request-syntax.md#引用与合并)，按 `variants` 或 `tasks` 展开各项。引用重用的是声明的数据。

请求文件可以包含多个任务。只给一个动作传字符串时，也可用[快捷调用](request-syntax.md#单次调用)。

- **查看输入**：`global-jr preview` 核对动作绑定和已声明的输入约束，列出每项参数及来源，不执行动作函数或查重函数 `key`。因此预览通过不代表[槽位结果](plugins.md#嵌套调用与复用)或[回调的实参与返回值](plugins.md#回调参数)已通过校验。
- **取得结果**：示例中 `count` 收到对象 `{text: "Quick start"}`，返回数字 `11`。`jr` 将结果与项名放进数组；只用 `run` 且未声明 `variants` 时，项名为 `default`。

组合动作可以在声明的槽位里接收另一个动作。插件用 `ctx.get` 按需读取只读值，或用 `ctx.call` 发起调用。两个位置写了相同输入，默认仍是两次调用；插件可用 [`key` 声明哪些结果可以复用](plugins.md#嵌套调用与复用)。

## 选择运行方式

先选**谁负责执行**，再选**调用方等到什么时候**。例如，关掉终端后还要继续处理，就交给服务。想马上看到这批的结果，也可以留在终端等待同一份提交。

| 执行方 | 当前入口 | 何时返回 |
| --- | --- | --- |
| 当前进程 | `global-jr run`，每次新建运行时，可在[请求中限制资源占用](request-syntax.md#调度) | 执行成功返回逐项结果，失败报告错误 |
| 已有应用 | 从源码[嵌入运行时](plugins.md#嵌入运行时)，多批可共用同一实例 | 应用决定何时等待执行结果，并负责实例的生命周期 |
| 常驻服务 | 终端用 [`global-jr batch submit`](hosting.md#本机示例)，项目用 [`request` 动作](hosting.md#用动作提交和查询) | 默认在服务保存整批后取回执。动作传 `wait: true` 或在终端用 `batch wait` 等待原提交 |

例如在[排序示例](../examples/README.md#两个项目共用一次提交)运行 `global-jr run request.yaml`，本地执行 `$svc.request`，服务执行内层的 `$choose`。本地预览不能证明服务上有这个动作。服务接管后，即使客户端停止等待也不会取消任务。换个项目用 `query` 查原号，按[各项状态](hosting.md#根据回执继续)判断结果。

动作返回 Promise 不会让进程常驻。需要在客户端退出后继续发起新一轮请求，由部署方在服务端[启用规则](hosting.md#自动触发)。
