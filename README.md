# Just Run

**让拆解和复用成为最顺手的做法。**

Just Run（JR）用一套共同的插件契约，把你写的函数和程序接起来。一个工具既能直接用，也能把其中一步交给其他项目复用。

比如，笔记工具把统计标题长度的函数公开为**动作** `count`。在笔记项目里运行 `jr notes count "Quick start"`，得到 `11`。编辑器在 [`jr.yaml`](docs/projects/create.md) 里引用同一个动作，拿到去除首尾空白后的字符数，自己决定多长算超限。

JR 自己也是一个项目，按同样的约定组合了命令行、请求执行、构建和托管。[从生图 CLI 到 Just Run](docs/development/philosophy.md) 讲了这套约定的由来。

| 想做什么 | 从这里开始 |
| --- | --- |
| 第一次使用 | [运行 JR](docs/installation/start.md#运行-jr) · [试用笔记工具](#试用笔记工具) · [查阅本机文档](docs/installation/start.md#查阅本机文档) |
| 找现成的工具 | [浏览插件](plugins/README.md) · [使用已有工具](#使用已有工具) · [安装与更新](docs/installation/start.md#安装项目) |
| 组合和复用 | [在另一个项目里复用](#在另一个项目里复用) · [接入自己的项目](#接入自己的项目) · [三个镜头，只写一次共同设置](examples/README.md#运行三镜头示例) |
| 在应用或服务中使用 | [程序接口与资源管理](#在程序中使用) · [后台运行](#在后台运行) |
| 交付或维护 | [从源码运行](docs/development/guide.md#从本仓运行) · [构建与发布](docs/distribution/build.md) · [提交 Issue 或 PR](docs/development/contributing.md) · [文档导航](docs/document-navigation.md) |

## 使用已有工具

先[准备两个命令](docs/installation/start.md#运行-jr)，用 `global-jr check` 确认入口。完整发行版和源码还会给出本版 README 路径。

- **查命令**：`jr --help` 看[最近项目](docs/execution/overview.md#从目录找到入口)的命令，没有项目时看全局环境。`global-jr --help` 查管理命令，`global-jr plugin list` 查[全局工具](plugins/README.md#选择查询范围)。
- **在不同目录使用命令**：`global-jr add ../tool` 把受信的本地项目接入全局环境，随后用 [`global-jr <命令名>`](docs/installation/start.md#调用全局工具) 调用。
- **在项目请求里引用动作**：在使用方项目根目录运行 `global-jr add ../tool --project .`，把工具加入该项目的依赖。其他来源见[安装项目](docs/installation/start.md#安装项目)。
- **让助手使用 JR**：`global-jr skill` 输出与当前版本配套的 [Skill](skills/just-run/SKILL.md)。

## 试用笔记工具

从[本版 README](docs/installation/start.md#查阅本机文档) 所在目录复制整个 [`examples/command-tree/`](examples/command-tree/jr.yaml) 到空工作目录，保留这段相对路径。在工作目录运行：

```sh
cd examples/command-tree
jr notes count "Quick start"
```

输出 `11`。想看命令怎么传参，试试 `jr notes title format --help=cli`，再运行其中的示例 `jr notes title format "Quick start" --upper`，输出 `QUICK START`。

## 运行第一个动作

留在 `examples/command-tree/`，先查 `count` 的输入和结果，再用[请求文件](examples/command-tree/count.yaml)调用它。查询只读声明；[预览](docs/execution/overview.md#从请求得到结果)和运行都会加载模块，只对受信项目操作。

```sh
global-jr plugin info count --kind action --project .
global-jr preview count.yaml
global-jr run count.yaml
```

预览首项的 `action` 是 `count`，`input` 与动作的 `examples[0]` 都是 `{"text":"Quick start"}`。运行返回 `[{"id":"default","result":11}]`。同一个动作还可以[批量统计标题](examples/README.md#批量统计标题)或[从项目外调用](docs/execution/overview.md#从目录找到入口)。

## 在另一个项目里复用

从[笔记项目](#试用笔记工具)的 `examples/command-tree/` 返回上一级，新建同级目录 `editor/`。在 `editor/jr.yaml` 中用别名 `book` 引用笔记项目，给它的 `count` 动作配一条编辑器命令：

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  cli:
    title-length <text>: $book.count
```

进入 `editor/`，运行 `jr title-length "Quick start"` 得到 `11`。也可以把以下请求保存为同目录的 `length.yaml`，执行 `global-jr run length.yaml`：

```yaml
run: {$book.count: {text: "Quick start"}}
```

请求返回 `[{"id":"default","result":11}]`。两种用法都调用笔记项目的 `count`。只在请求里调用时，清单保留 `plugins` 即可。

编辑器也能提供自己的动作。接下来，试试[让编辑器和书目工具共用加书名号的函数](examples/README.md#把新写的一步留给别人)。

## 接入自己的项目

先问一句：**下一个使用方会换掉什么？** 例如[检查视频尺寸](examples/README.md#用已有程序检查视频尺寸)时，`ffprobe` 读出宽度，JS 函数判断是否达标。剪辑和预览项目可以在请求里分别指定最低宽度。

| 需要做什么 | 选用的方式 |
| --- | --- |
| 使用已有能力 | 在[项目清单](docs/projects/create.md#本地项目)里声明依赖，用别名引用公开动作或[挂载命令树](docs/projects/commands.md#组合已有命令) |
| 补上缺的一步 | [绑定 JS/TS 函数](docs/plugins/binding.md#模块与声明)，或在本地接入[输出 JSON 的程序](docs/plugins/binding.md#原生命令)；已有 Node CLI 可[保留原入口](docs/projects/commands.md#已有命令) |
| 让调用方选择 | 用[请求](docs/execution/requests.md)传入数据，用[回调](docs/plugins/binding.md#把哪些选择留给使用方)替换其中一步 |
| 交付工具 | 让其他项目继续组合，选[插件包](examples/plugin-package.md#从源码联调到插件包)；直接交付命令，选[独立构建](docs/distribution/build.md#分发命令树) |

## 在程序中使用

- **调用动作**：[JS/TS 运行库](packages/runtime/README.md)在进程内直接传值、取结果；[Python 和 Rust 客户端](docs/service/clients.md)调用已有服务。见[选择运行方式](docs/execution/overview.md#选择运行方式)。
- **在 Node 应用中复用**：[管理插件实例](packages/runtime/README.md#管理插件实例) · [读写与借用数据](packages/runtime/README.md#读写与借用数据) · [选择传值、借用或增量刷新](packages/runtime/README.md#选择交接方式)。
- **限制并发**：[给一批请求加约束](docs/execution/requests.md#调度) · [实例和动作共用额度](packages/runtime/README.md#同时限制实例和动作) · [占用失败与接续](docs/plugins/usage.md#占用失败与接续) · [外部程序申请额度](docs/hosting/limits.md#在外部进程执行只申请共享额度)。

## 在后台运行

- **使用已有服务**：按部署方提供的[连接方式](docs/hosting/batches.md#准备与连接)核对进程身份和权限。已配置本机默认实例时，用 `global-jr service health --connect-only`。
- **首次部署**：先[配置并启动空实例](docs/service/instances.md#第一次启动)，再[预览项目入口](docs/service/attachments.md#接入监测项目试跑余额提醒)。管理员核准修订后用 `attach` 启用动作和规则。
- **沿用项目命令**：默认每个进程独立计量。要跨进程共享额度，由部署方[将动作绑定到同一实例](docs/execution/overview.md#将原命令绑定到实例)。普通调用等待结果，单项托管请求可用 `global-jr run --submit` 先取回执。
- **交给服务执行**：用 [`global-jr batch submit`](docs/hosting/batches.md#本机示例) 提交一项或多项，收到回执就可退出。用 [`global-jr batch wait`](docs/hosting/batches.md#根据回执继续) 按原号等结果；要跨提交暂停或重跑几项，用 [`global-jr execution`](docs/hosting/executions.md)。
- **安排先后顺序**：同批任务可以[声明前置关系并离线预览](docs/execution/scheduling.md#同批前置关系)，再[一次提交、按原号查结果](docs/hosting/batches.md#一次提交有前置关系的任务)。
- **按时间或事件触发**：应用可用[进程内回调](packages/runtime/README.md#本地事件和计时)。交给服务时，由项目[声明订阅](docs/service/attachments.md#订阅和上报)，部署方[授权自动触发](docs/hosting/events.md#自动触发)。见[余额提醒示例](docs/service/attachments.md#接入监测项目试跑余额提醒)。
- **维护实例**：[按需启动与空闲退出](docs/service/instances.md#显式开启空闲退出) · [检查服务](docs/hosting/management.md#检查目标服务) · [调整共享额度](docs/hosting/limits.md) · [改序和激活批次](docs/hosting/queue.md) · [备份与恢复](docs/hosting/recovery.md#保存和恢复)。

[离线排序示例](examples/README.md#两个项目共用一次提交)演示两个项目如何共用一次提交：一个项目提交，另一个查询。示例使用完整发行版随附的 [`request` 和 `query` 动作](docs/hosting/batches.md#用动作提交和查询)；只有单文件时，可用 [`global-jr batch`](docs/hosting/batches.md#根据回执继续) 操作已有服务。
