# Just Run

**用擅长的语言实现能力，用声明把它们组合起来。**

Just Run（JR）让你把已有函数和程序接到一起。比如，笔记工具已经会统计标题长度，编辑器就能直接调用它，给它换个命令名，或把结果交给下一步。两个项目共用一份实现。

可复用的单位是**动作**。最简单的动作就是一个接收输入、返回结果的函数。**项目**用 [`jr.yaml`](docs/projects/create.md) 声明依赖和公开入口。可以从命令行调用动作，用 YAML 请求组合它们，或在程序里直接传值、取结果。

JR 自己也是一个项目，默认组合了命令行、请求执行、构建和托管等能力。

| 我想做什么 | 从哪里开始 |
| --- | --- |
| 第一次使用 | [运行 JR](docs/installation/start.md#运行-jr) · [试用笔记工具](#试用笔记工具) · [本机文档](docs/installation/start.md#查阅本机文档) |
| 找到并接入已有工具 | [内置能力](plugins/README.md#内置能力) · [可选项目](plugins/README.md#可选项目) · [查命令和动作](plugins/README.md) · [核对来源和随包示例](plugins/README.md#查询交付的命令和来源) · [安装和更新](docs/installation/start.md#安装项目) |
| 设计自己的项目 | [在另一个项目里复用](#在另一个项目里复用) · [动作与组合](docs/plugins/binding.md#把哪些选择留给使用方) · [项目清单](docs/projects/create.md) · [请求语法](docs/execution/requests.md) |
| 从程序调用动作 | [JS/TS：用独立的 Node 包计数](packages/runtime/README.md) · [Python/Rust：调用已有服务](docs/service/clients.md) · [选择执行环境](docs/execution/overview.md#选择运行方式) |
| 在同一 Node 应用中复用插件和数据 | [管理实例](packages/runtime/README.md#管理插件实例) · [读写同一张表](packages/runtime/README.md#读写与借用数据) · [选择传值、借用或增量刷新](packages/runtime/README.md#选择交接方式) |
| 限制并发或共享资源 | [给一批请求加约束](docs/execution/requests.md#调度) · [动作立即尝试或排队](docs/plugins/usage.md#占用失败与接续) · [实例和动作共用额度](packages/runtime/README.md#同时限制实例和动作) · [外部程序只申请额度](docs/hosting/limits.md#在外部进程执行只申请共享额度) |
| 让项目在后台运行 | [沿用原命令或提交整批](#在后台运行) · [启动空实例](docs/service/instances.md#第一次启动) · [接入项目并试跑提醒](docs/service/attachments.md#接入监测项目试跑余额提醒) |
| 让同批任务等指定项成功或结束后再运行 | [声明前置关系并离线预览](docs/execution/scheduling.md#同批前置关系) · [一次提交整批，按原号查结果](docs/hosting/batches.md#一次提交有前置关系的任务) |
| 维护正在运行的服务 | [按需启动与空闲退出](docs/service/instances.md#显式开启空闲退出) · [检查服务](docs/hosting/management.md#检查目标服务) · [调整共享额度](docs/hosting/limits.md) · [改序和激活批次](docs/hosting/queue.md) · [备份、升级和恢复原单](docs/hosting/recovery.md#保存和恢复) |
| 按时间或事件触发 | [进程内回调](packages/runtime/README.md#本地事件和计时) · [服务订阅和上报](docs/service/attachments.md#订阅和上报) · [选择触发条件](docs/hosting/events.md#选择触发条件) |
| 交付工具 | [从源码联调到插件包](examples/plugin-package.md#从源码联调到插件包) · [构建和发布](docs/distribution/build.md) |
| 反馈问题或修改 JR | [提交 Issue 或 PR](docs/development/contributing.md) · [文档导航](docs/document-navigation.md) · [源码开发与验证](docs/development/guide.md) |

## 使用已有工具

已安装时，用 `global-jr check` 核对运行入口和本版 README 路径。只有 `just-run.min.mjs` 时，先[临时启用两个命令](docs/installation/start.md#临时使用两个命令)；使用源码时，先[准备开发环境](docs/development/guide.md#从本仓运行)。

- **找命令**：`jr --help` 看[最近项目](docs/execution/overview.md#从目录找到入口)的命令，没有项目时使用全局环境。`global-jr --help` 看全局管理命令，`global-jr plugin list` 列出全局依赖提供的命令。
- **给当前项目加工具**：在项目根用 `global-jr add ../tool --project .` 联调受信目录。拿到插件包或 JR 发行清单时，[按来源选用 `add` 或 `use`](docs/installation/start.md#安装项目)。省略 `--project .` 会改全局环境。
- **让助手调用或编写插件**：用 `global-jr skill` 取得与当前版本配套的 [Skill](skills/just-run/SKILL.md)。

## 试用笔记工具

从[本版 README](docs/installation/start.md#查阅本机文档) 所在目录把 [`examples/command-tree/`](examples/command-tree/jr.yaml) 复制到空工作目录，保留这段相对路径。从工作目录运行：

```sh
cd examples/command-tree
jr notes title format --help
jr notes title format --help=cli
jr notes title format "Quick start" --upper
jr notes count "Quick start"
```

`format` 的[参数示例](plugins/cli/README.md#给命令写帮助和示例)有两种显示方式：`--help` 显示输入对象，`--help=cli` 显示下一行可直接运行的命令。最后两条分别输出 `QUICK START` 和 `11`。在[同一个模块](examples/command-tree/text.mjs)中，`format` 直接接收命令参数，`count` 还可由请求调用。

## 运行第一个动作

留在笔记目录，用全局命令查当前项目的动作，再[预览请求](docs/execution/overview.md#从请求得到结果)。查询只读声明；预览会加载模块，只对受信项目操作。

```sh
global-jr plugin list --project .
global-jr plugin info notes --project . --path "title format"
global-jr plugin info count --kind action --project .
global-jr preview count.yaml
```

查 `notes` 时，`--path` 只写根命令之后的词。看 `location.entry` 确认命中的入口，`examples` 给出 `title format` 的命令参数。要写计数请求，查 `count` 动作的输入契约。

核对 [`count.yaml`](examples/command-tree/count.yaml) 的预览：首项 `action` 是 `count`，`input` 与详情的 `examples[0]` 一致，都是 `{"text":"Quick start"}`。运行 `global-jr run count.yaml` 得到 `[{"id":"default","result":11}]`。接下来可以[按契约替换标题处理回调](docs/projects/create.md#从查询结果替换回调)，或[批量统计标题](examples/README.md#批量统计标题)。

**从项目外运行**：另开终端，在最初的工作目录运行 `global-jr run --project examples/command-tree examples/command-tree/count.yaml`，结果仍是 `11`。`--project` 选[动作来源](docs/execution/overview.md#从目录找到入口)，请求文件名仍相对工作目录。请求内的路径和 `-` 见[路径与标准输入](docs/execution/inputs.md#路径与标准输入)。

## 在另一个项目里复用

要给编辑器加一条检查标题长度的命令，从当前的 `examples/command-tree/` 返回上一级，在旁边新建 `editor/jr.yaml`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  cli:
    title-length <text>: $book.count
```

进入 `editor/`，运行 `jr title-length "Quick start"` 得到 `11`。要直接使用计数结果，在这里把以下请求保存为 `length.yaml`，执行 `global-jr run length.yaml`：

```yaml
run: {$book.count: {text: "Quick start"}}
```

请求返回 `[{"id":"default","result":11}]`。两种用法都调用笔记项目的 `count`。编辑器决定命令叫什么，笔记工具负责怎么计数。如果只需在请求里调用，清单保留 `plugins` 就够了。

## 接入自己的项目

先问一句：**下一个使用方会换掉什么？** 稳定的算法留在代码里，变化的选择交给使用方。只在一个函数里用到的辅助步骤，直接调用即可。

| 设计问题 | 从哪里着手 |
| --- | --- |
| 提供什么？ | 给可独立复用的行为取名，约定输入和结果。[绑定 JS/TS 函数](docs/plugins/binding.md#模块与声明)，或在本地接入[输出 JSON 的外部程序](docs/plugins/binding.md#原生命令)。 |
| 依赖什么？ | 先查其他项目的公开动作。在 `plugins` 里[引用项目](docs/projects/create.md#本地项目)，通过别名调用。 |
| 哪些选择会变？ | 输入不同就传参数；需要替换某一步，试试[只换一个回调就切换存储方式](examples/plugin-callbacks.md#手写回调)。 |
| 如何使用？ | 终端用[命令](plugins/cli/README.md)，其他项目调用动作或[挂载命令树](docs/projects/commands.md#组合已有命令)。 |

例如[用已有程序检查视频尺寸](examples/README.md#用已有程序检查视频尺寸)：`ffprobe` 读出宽度，JS 函数判断是否达标，剪辑和预览项目只需在请求里写各自的最低宽度。

已有 Node CLI 可以先[保留原入口](docs/projects/commands.md#已有命令)。交付时，其他项目还要继续组合就选[插件包](docs/distribution/package.md#交付可组合的插件包)，只需要一条独立命令就选[独立构建](docs/distribution/build.md#分发命令树)。

[可选媒体插件](plugins/README.md#可选项目)的音频、视频、图像和绘图动作默认逐次启动 Python。同一 Node 应用需要连续串行调用时，见[用源码复用进程](docs/plugins/native-processes.md#用同一个动作比较)。

## 在后台运行

- **使用已有服务**：按部署方提供的[连接方式](docs/hosting/batches.md#准备与连接)核对进程身份和权限。已配置本机默认实例时，用 `global-jr service health --connect-only`。
- **首次部署**：先[配置并启动空实例](docs/service/instances.md#第一次启动)，再[预览项目入口](docs/service/attachments.md#接入监测项目试跑余额提醒)。管理员核准修订后用 `attach` 启用动作和规则。

- **沿用项目命令**：默认每个进程独立计量。要跨进程共享额度，由部署方[将动作绑定到同一实例](docs/execution/overview.md#将原命令绑定到实例)。普通调用等待结果，单项托管请求可用 `global-jr run --submit` 先取回执。
- **整批交给服务**：用 [`global-jr batch submit`](docs/hosting/batches.md#本机示例) 提交，收到回执就可退出。用 `global-jr batch wait` [按原号等结果](docs/hosting/batches.md#根据回执继续)。定期产生新请求时，由项目声明规则，部署方[授权服务自动触发](docs/hosting/events.md#自动触发)。

在[离线排序示例](examples/README.md#两个项目共用一次提交)中，一个项目提交，另一个项目读取结果。再把回调从“最稳定”换成“最快”，结果从 A 变为 B，同一轮只采集一次。示例使用完整发行版随附的 [`request` 和 `query` 动作](docs/hosting/batches.md#用动作提交和查询)；只有单文件时，可用 [`global-jr batch`](docs/hosting/batches.md#根据回执继续) 操作已有服务。
