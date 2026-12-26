# 用哪些能力组合 JR？

按[入口组合能力](../records/decisions/261226-compose-capabilities-without-a-project-model.md)：先看调用方要什么结果，再查[直接依赖](#直接依赖基线)和[验证入口](#从使用方式找到实现)。升级时见[迁移已有配置和调用方](#迁移已有配置和调用方)。

## 一次调用选择什么

箭头从调用方指向直接使用的能力。节点可以是函数或包的子入口。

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

例如[笔记命令](../../plugins/cli/examples/command-tree/notes.mjs)直接调用函数。需要动作契约时，由组合入口把命令接到动作：CLI 解析参数，声明读取和绑定选定实现，执行器运行已绑定的动作。

## 直接依赖基线

每个入口默认只引入表内列出的能力。通用值和槽位契约不逐行列出，源码包的[依赖和链接](setup.md#单独消费源码入口)另查。提出新依赖时，先用移除前后的对照说明哪个入口的什么结果会改变。

| 使用入口 | 使用哪些能力 |
| --- | --- |
| 基础 CLI、Schema、文档读写、路径、原生进程、事件、时间、统计 | 各自独立，不预设相互依赖 |
| DSL 展开清单 | 文档读写 |
| DSL 解析请求 | 文本用 `/document`，展开无调度的任务用 `/tasks`。完整请求入口 `/request` 还使用 Execution 的策略校验 |
| Settings 的 `/schema` | 用 Schema 和路径规则校验声明 |
| Settings 的 `/layers` | 声明校验、文档读写和路径解析；可用调用方传入的函数取默认值 |
| Settings 默认入口 | 分层解析、取值请求和回调授权；实际取值或调用已授权回调时按需执行全局清单中的本地动作 |
| 动作声明读取 | 文档读写、DSL、Schema |
| 绑定已导入的模块 | [`bindModule`](../../plugins/actions/bind.ts) 用 Contracts 核对模块导出，绑定选项由调用方提供 |
| 执行动作、批次 | 执行动作用 Schema 校验输入和结果；批次使用请求预检和动作执行 |
| 由声明运行本地请求 | 动作声明读取、绑定、请求解析、策略校验、请求预检和批次执行 |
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
| 运行已知的本地模块 | [解析命令目标](../../plugins/cli/target.ts)、[绑定模块](../../plugins/local/modules.ts) | [分步验证](../../tests/projects/independent-command.test.ts)：解析和绑定不加载执行器或 DSL；用 `--config` 运行不加载清单和选源 |
| 读、调本地动作 | [Actions](../../plugins/actions/README.md) 的 `/read` 与主入口 | [逐项补齐依赖](../../tests/projects/actions-independent.test.ts)，只读时连业务模块也可移走 |
| 跨清单查找与调用 | [选源](../../plugins/sources/source.ts)、[按用途读取](../../plugins/declarations/manifest.ts)、[组合请求](../../plugins/local/requests.ts) | [只查动作](../../tests/projects/dependency-command.test.ts)不展开无关的命令引用；完整查看、构建和授权仍核对各自所需的全部声明 |
| 查询和分派命令 | [管理入口](../../plugins/manager/README.md)、[文档定位](../../plugins/declarations/documentation.ts) | [移开安装器和本地执行端](../../tests/installation/manager-independent.test.ts)后仍可查询、运行独立脚本；[定位文档](../../tests/execution/document.test.ts)时可移开校验器 |
| 给应用选执行环境 | [Runtime](../../plugins/runtime/README.md) 的 `/local`、`/actions`、`/remote` 与 `/service` | [本地函数](../../tests/execution/independent-runtime.test.ts)不装内核；[按地址调用](../../tests/service/remote-client.test.ts)不启动实例 |
| 读取设置 | [选择入口](../../plugins/settings/development.md#从-node-调用)与[执行取值请求](../../plugins/settings/requests.md) | [只合并配置](../../tests/projects/settings-boundary.test.ts)不用加载动作；[随版包](../../tests/integrations/settings-package.test.ts)可直接执行取值请求 |
| 交付 | [制品目标选择](../../plugins/distribution/artifact.ts) | [构建普通脚本和静态资源](../../tests/distribution/independent-build.test.ts)不加载动作执行器、离线交付或服务端 |

按[入口分别验证调用、交付和维护](../records/decisions/261226-verify-independence-per-entry.md)。一个包可以同时提供[默认组合和单项能力](../records/decisions/261226-resolve-settings-actions-at-default-entry.md)。源码运行、构建和类型检查要分别核对依赖；消费制品时还要看实际内联和随包交付的内容。

### 哪些选择会增加依赖

- [事件投递](../../plugins/events/events.ts)和[时间计算](../../plugins/time/time.ts)独立可用。选择两个包的 `/triggers` 时，还要调度内核的触发规则，处理[错过多轮的巡检](../../plugins/service/hosting/events.md#选择触发条件)等情形。
- Runtime 的[内存数据交接](../../plugins/runtime/data.md#选择交接方式)可以直接传值或借用。订阅变化或增量交接时，内存提供方才需要事件流。
- 按地址连接的客户端使用回执契约和请求槽位区分普通数据与本地输入。按实例名连接还需本机实例管理，命令上传附件还需准备输入。托管端冻结动作时，要一并保存[延迟读取的资源](../../tests/hosting/host-bindings.test.ts)供原单恢复。
- 读锁不需要动作校验器。安装入口要在缓存锁落盘前校验外置契约，因此由[安装方](../../plugins/install/install.ts)提供校验步骤。构建制品时也不能只复制必装依赖，须按选用的入口[恢复本地可选链接](../../tests/distribution/root-manifest.integration.ts)。
- 构建时，检查组合请求需要展开槽位并校验调度策略。执行[作者请求](../../plugins/build/artifacts.md)或[资源生成动作](../../plugins/build/resources.md)才需要本地动作执行器。

默认 JR 如何选用这些入口，见[根清单和实现分工](root-manifest.md#维护根清单)。业务项目也可自行组合，例如[判题工具](../../plugins/extensions/system-one/examples/system-one-composition.md)用回调选择发送和统计实现。

## 迁移已有配置和调用方

### 按用途迁移 `project`

旧配置中的 `project` [按使用处解释](../records/decisions/261226-name-inputs-by-role.md)。下表中的输入仍接受旧键，读取时不改写原件。同一项即使值相同也不能并写新旧键。只改对应位置，保留示例和业务数据中的同名键。

| 旧键所在位置 | 新写法与含义 |
| --- | --- |
| [本地具名依赖](../../plugins/install/releases.md#在本地项目中按名称声明依赖) | `marker: {release: stamp, version: ^1.2.0}`；`stamp` 是发行名，`marker` 是本地别名 |
| [服务动作绑定](../../plugins/service/hosting/management.md#在服务配置中选动作)、[接入目标](../../plugins/service/attachments.md#选择实现与换版)、[触发授权](../../plugins/service/hosting/events.md#用计数服务试跑余额提醒) | `manifest: ../app/jr.yaml` 指向相应清单，已有授权和进度按[服务恢复说明](../../plugins/service/hosting/recovery.md#迁移服务清单路径)核对 |
| [构建目标](../../plugins/build/artifact.ts)、应用打包、发布、版本联动和 [`buildLibrary`](../../plugins/build/package.md#在-node-中调用构建插件) | `directory: ./plugin` 选源码目录。`buildLibrary` 要求绝对路径；发布时 `dir` 另指制品目录 |
| [构建插件的作者调用槽位](../../plugins/build/inputs.ts) | `invocation: {$input: {}}` 取得清单绝对路径 `file` 和命令参数数组 `args`；同步[调整槽位声明](../../plugins/build/artifacts.md#迁移旧请求) |

旧[制品说明](../../plugins/build/descriptions.ts)中的 `project` 由[读取端](../../plugins/declarations/artifact.ts)逐处转为 `provider`。公开入口、原声明和绑定各自取值；同一处混用两个键会报错。

[随版管理动作](../../plugins/README.md#组合随版工具动作)路径中的 `project` 是安装目录名。启动器的跨进程传参、存量授权摘要和在途任务的冻结键也保留原协议。

### 更新结果读取方

兼容旧输入不代表输出保留双份字段。按实际消费的位置更新脚本：

| 读取位置 | 原字段或值 | 现在读取 |
| --- | --- | --- |
| [安装结果](../installation/start.md#指定写入目标) | `projects` | `manifests`，本机准备好的发行版清单路径数组 |
| [接入预览](../../plugins/service/attachments.md#预览并启用) | `preview.project` | `preview.manifest`，服务解析出的清单绝对路径 |
| [引用分析](../../plugins/declarations/README.md#引用查询的范围) | `kind: project` | `kind: manifest`，本地依赖清单引用 |
| [查询结果](../../plugins/manager/query.md#读取查询结果) | 各层的 `project` | `provider`、`declaration.provider` 和存在绑定时的 `binding.provider`，分别配合同层 `version` |
| [命令上下文](../../plugins/cli/inputs.md#读取调用上下文) | `cli.projectDir` | `cli.consumerDir`，可选的使用方目录；当前工作目录仍看 `cli.cwd` |

### 更新源码导入和参数

以下源码入口不保留旧别名。使用已交付的命令或 Node Runtime 时，另见[旧脚本对照](../../plugins/manager/query.md#迁移旧脚本)。

- **管理依赖**：`manageProject` 改用 [`manageDependencies`](../../plugins/install/install.ts)。第三个参数 `location` 可直接传使用方清单路径；使用选项对象时，把 `projectFile` 改为 `consumerManifest`。
  - 本地示例：`manageDependencies("install", {}, { consumerManifest: "./app/jr.yaml" })`。
  - **省略使用方清单意味着操作全局环境**。旧键 `projectFile` 和其他未识别的选项会在写入前被拒绝。
- **解析依赖**：`projectRef` 改用 [`dependencyRef`](../../plugins/sources/references.ts)，`selectProject` 改用 [`selectDependency`](../../plugins/sources/source.ts)。
- **读取设置**：原 `@just-run/settings-requests` 的取值和回调入口改从 `@just-run/settings` 导入。若只需合并普通值，选 [`@just-run/settings/layers`](../../plugins/settings/development.md#从-node-调用)。
- **校验契约**：`@just-run/contracts/schema` 改用 `@just-run/schema`。原 `contracts/bindings` 中的函数按用途导入：
  - `asJson`、`digest`：`@just-run/contracts/json`。
  - `nested`：`@just-run/contracts/slots`。
  - `preflight`、`slotResults`：`@just-run/schema/preflight`。
