# 用哪些能力组合 JR？

这是[组合入口的设计约束](../records/decisions/261226-compose-capabilities-without-a-project-model.md)。箭头从使用方指向直接使用的能力。
表中每行等同于一组出边。没有列出的依赖默认不引入。节点可以是函数或子入口，不要求各自建包。

## 一次调用选择什么

```mermaid
flowchart LR
  node[Node 调用方] --> fn[普通函数]
  standalone[独立命令] --> cli[CLI]
  standalone --> fn
  command[用命令调动作] --> cli
  command --> call[按声明调用]
  call --> read[动作声明读取]
  call --> bind[绑定]
  call --> run[执行]
  call -.选择实现.-> fn
```

例如[笔记命令](../../plugins/cli/examples/command-tree/notes.mjs)直接调用函数，换一个调用方才把命令接到动作。不要让 CLI 自行查找执行器，也不要让执行器读取清单。

## 直接依赖基线

| 使用入口 | 使用哪些能力 |
| --- | --- |
| 基础 CLI、Schema、文档读写、路径、原生进程、事件、时间、统计 | 各自独立，不预设相互依赖 |
| DSL | 文档读写 |
| Settings | Schema、文档读写、路径 |
| 动作声明读取 | 文档读写、DSL、Schema |
| 绑定、执行 | 各自使用 Schema |
| 请求解析、批次执行 | 前者使用 DSL，后者使用执行 |
| 由声明运行本地请求 | 动作声明读取、绑定、请求解析、批次执行 |
| 本地 Runtime | 执行、批次执行 |
| 调度器、受调度的执行 | 调度器使用调度内核；调度执行组合调度器与执行 |
| 触发规则、托管执行 | 规则使用事件与时间；托管使用调度执行、规则、状态存储与恢复 |
| 服务端、客户端 | 各自使用通信契约，服务端另用托管执行 |
| 来源解析、依赖锁 | 来源解析使用文档读写和路径；依赖锁使用文档读写 |
| 安装与更新 | 来源解析、版本选择、依赖锁、包管理 |
| 独立入口构建、制包 | 各自使用依赖分析、编译、资源处理；制包另用包管理 |
| 离线交付、发行 | 离线交付使用依赖分析、资源、锁；发行使用版本选择和资源 |

## 从使用方式找到实现

| 需要的结果 | 从哪里开始 | 怎样确认没有多带能力 |
| --- | --- | --- |
| 在 Node 中调用笔记函数 | 直接导入 [text.mjs](../../examples/command-tree/text.mjs) | 不读清单，不经过 JR |
| 给函数加命令 | [CLI 命令树](../../plugins/cli/examples/command-tree/standalone.md)；清单也可直接指定模块 | [直接调用](../../tests/projects/module-command.test.ts)不运行同模块的动作钩子，改用 `$count` 才检查动作契约 |
| 读、调本地动作 | [Actions](../../plugins/actions/README.md) 的 `/read` 与主入口 | [逐项补齐依赖](../../tests/projects/actions-independent.test.ts)，只读时连业务模块也可移走 |
| 跨清单查找与调用 | [选源](../../plugins/sources/source.ts)、[按名读取](../../plugins/declarations/manifest.ts)、[组合请求](../../plugins/local/requests.ts) | [点查](../../tests/projects/dependency-command.test.ts)不展开兄弟入口；完整查看、构建和授权仍核对各自所需的全部声明 |
| 查询依赖、入口和说明 | [管理入口](../../plugins/manager/README.md)、[文档定位](../../plugins/declarations/documentation.ts) | [只查](../../tests/installation/manager-independent.test.ts)时移开安装器与执行器；[定位文档](../../tests/execution/document.test.ts)时移开校验器 |
| 给应用选执行环境 | [Runtime](../../plugins/runtime/README.md) 的 `/local`、`/actions`、`/remote` 与 `/service` | [本地函数](../../tests/execution/independent-runtime.test.ts)不装内核；[按地址调用](../../tests/service/remote-client.test.ts)不启动实例 |
| 读取设置 | [静态读写](../../plugins/settings/README.md)与[执行取值请求](../../plugins/settings/requests.md) | [只合并配置](../../tests/projects/settings-boundary.test.ts)不用加载动作 |
| 交付 | [制品目标选择](../../plugins/distribution/artifact.ts) | [独立构建](../../tests/distribution/independent-build.test.ts)不需要离线交付或服务端 |

这些对照针对**选中的入口**。完整源码包可以包含其他入口的可选依赖，随版制品也可以内联多项能力。构建、类型检查和运行时的前提要分别核对。

### 为什么还有 `project`

没有统一的 Project 对象，但仍有对外字段使用这个名字。它们的值不能互换：

| 出现位置 | 具体含义 |
| --- | --- |
| [按名安装](../installation/releases.md#在本地项目中按名称声明依赖)中的 `{project: stamp, version: ^1.2.0}` | 发行源里的名称；本地可以另起别名 |
| [服务接入](../service/attachments.md#选择实现与换版)和[触发授权](../hosting/events.md#用计数服务试跑余额提醒)中的 `project: ../app/jr.yaml` | 供服务定位声明的清单路径；接入时也用于核对能否替换已有绑定 |
| [制品目标](../../plugins/build/artifact.ts)中的 `project: ./plugin` | 要构建或制包的目录 |
| [作者请求](../../plugins/build/index.ts)中的 `project` 槽位 | 解析为清单文件 `file` 和命令参数 `args` |
| [查询结果](../plugins/query.md#读取查询结果)和[制品说明](../../plugins/build/descriptions.ts)中的 `project` | 入口来源名称，和版本一起标识提供方 |

[随版管理动作](../../plugins/README.md#组合随版工具动作)路径中的 `project` 是已有安装目录名。构建器、pnpm 和审阅工具各有局部输入类型，不是命令或动作都必须传入的模型。

### 哪些选择会增加依赖

- [事件投递](../../plugins/events/events.ts)和[时间计算](../../plugins/time/time.ts)独立可用。选择两个包的 `/triggers` 时，还要调度内核的触发规则。比如首轮时刻 10、间隔 10，实际在 39 唤醒，只交付 30，下一轮仍是 40。只把「当前时间加间隔」用于这个场景会误排到 49。
- 远程客户端使用回执契约和请求槽位来区分普通数据与本地输入。指定实例名才需要本机选择与启动；命令上传附件时还要准备输入。托管冻结必须连同[延迟读取的资源](../../tests/hosting/host-bindings.test.ts)一起保存，只复制动作模块会让原单无法恢复。
- 读锁不需要动作校验器。安装入口要在缓存锁落盘前校验外置契约，因此由[安装方](../../plugins/install/install.ts)提供校验步骤。构建制品时也不能只复制必装依赖，须按选用的入口[恢复本地可选链接](../../tests/distribution/root-manifest.integration.ts)。

## 由外层做选择

默认 JR 选用启动、命令、查询、本地执行、管理、交付、服务和设置入口。
启动入口定位路径，命令入口使用 CLI，查询入口读取声明或来源。按需接入安装更新、构建、制包、离线交付、发行、服务端、客户端和设置。

业务入口同理。例如判题工具可选择 System One 和设置，按回调提供发送和统计实现。普通过程需要调用外部进程时才接入原生进程。
功能选项带来的依赖归选择它的入口，不要求所有使用方一起安装。图外需要先给出移除对照，再决定是否修改边界。
