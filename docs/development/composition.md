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
| Settings 的 `/schema`、`/layers` | 前者校验声明，后者再用文档读写和路径解析分层值；均不执行 JR |
| Settings 默认入口 | 分层解析；取值时按需使用本地请求，绑定回调时核对消费方授权 |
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
| 读取设置 | [选择入口](../../plugins/settings/development.md#从-node-调用)与[执行取值请求](../../plugins/settings/requests.md) | [只合并配置](../../tests/projects/settings-boundary.test.ts)不用加载动作；[随版包](../../tests/integrations/settings-package.test.ts)可直接执行取值请求 |
| 交付 | [制品目标选择](../../plugins/distribution/artifact.ts) | [独立构建](../../tests/distribution/independent-build.test.ts)不需要离线交付或服务端 |

这些对照针对**选中的入口**。完整源码包可以包含其他入口的可选依赖，随版制品也可以内联多项能力。构建、类型检查和运行时的前提要分别核对。

### 为什么还有 `project`

旧配置中的 `project` 不是同一种输入。迁移时[按使用处改名](../records/decisions/261226-name-inputs-by-role.md)，不要全局替换。旧配置和制品仍能读取，不能在同一位置同时写新旧键。

| 使用处 | 新写法 |
| --- | --- |
| [按名安装](../installation/releases.md#在本地项目中按名称声明依赖) | `{release: stamp, version: ^1.2.0}` 选择发行名；本地别名不变 |
| [安装结果](../installation/start.md) | 从 `manifests` 而非 `projects` 读取本机准备好的清单路径数组 |
| [引用分析](../../plugins/declarations/README.md) | 依赖清单的引用种类为 `manifest` |
| [服务接入](../service/attachments.md#选择实现与换版)和[触发授权](../hosting/events.md#用计数服务试跑余额提醒) | `manifest: ../app/jr.yaml` 指向声明文件 |
| [制品目标](../../plugins/build/artifact.ts) | `directory: ./plugin` 选择构建或制包目录 |
| [作者请求](../../plugins/build/inputs.ts) | `invocation: {$input: {}}` 取得清单文件 `file` 和命令参数 `args` |
| [查询结果](../plugins/query.md#读取查询结果)和[制品说明](../../plugins/build/descriptions.ts) | `provider` 和版本标识提供方。转导时，公开入口、原声明和最终绑定的提供方可以不同 |
| [命令上下文](../../plugins/cli/inputs.md) | 读取 `cli.consumerDir` 而非 `cli.projectDir`；它可以不同于当前工作目录 |

[随版管理动作](../../plugins/README.md#组合随版工具动作)路径中的 `project` 是已有安装目录名。启动器传参、存量授权摘要和在途任务的冻结键也保留原协议。它们不是新输入的别名。

直接调用源码的宿主需要同步改用 [`manageDependencies`](../../plugins/install/install.ts) 和 `consumerManifest` 选项。判断依赖类型用 [`dependencyRef`](../../plugins/sources/references.ts)，选定来源用 [`selectDependency`](../../plugins/sources/source.ts)。这些源码入口不保留旧别名。

### 哪些选择会增加依赖

- [事件投递](../../plugins/events/events.ts)和[时间计算](../../plugins/time/time.ts)独立可用。选择两个包的 `/triggers` 时，还要调度内核的触发规则。比如首轮时刻 10、间隔 10，实际在 39 唤醒，只交付 30，下一轮仍是 40。只把「当前时间加间隔」用于这个场景会误排到 49。
- 远程客户端使用回执契约和请求槽位来区分普通数据与本地输入。指定实例名才需要本机选择与启动；命令上传附件时还要准备输入。托管冻结必须连同[延迟读取的资源](../../tests/hosting/host-bindings.test.ts)一起保存，只复制动作模块会让原单无法恢复。
- 读锁不需要动作校验器。安装入口要在缓存锁落盘前校验外置契约，因此由[安装方](../../plugins/install/install.ts)提供校验步骤。构建制品时也不能只复制必装依赖，须按选用的入口[恢复本地可选链接](../../tests/distribution/root-manifest.integration.ts)。

## 由外层做选择

默认 JR 选用启动、命令、查询、本地执行、管理、交付、服务和设置入口。
启动入口定位路径，命令入口使用 CLI，查询入口读取声明或来源。按需接入安装更新、构建、制包、离线交付、发行、服务端、客户端和设置。

业务入口同理。例如判题工具可选择 System One 和设置，按回调提供发送和统计实现。普通过程需要调用外部进程时才接入原生进程。
功能选项带来的依赖归选择它的入口。一个包可以同时提供[默认组合和单项能力](../records/decisions/261226-resolve-settings-actions-at-default-entry.md)，不强求安装时拆开。图外需要先给出移除对照，再决定是否修改边界。
