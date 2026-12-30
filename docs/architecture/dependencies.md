# 用哪些能力组合 JR？

按[入口组合能力](../records/decisions/261226-compose-capabilities-without-a-project-model.md)：先看调用方要什么结果，再查[直接依赖](#直接依赖基线)和[验证入口](#从使用方式找到实现)。

## 一次调用选择什么

箭头从调用方指向直接使用的能力。节点可以是函数或包的子入口。

```mermaid
flowchart LR
  managed[受管 jr] --> select[选择并核验宿主]
  select --> project[最近的 JR 项目]
  select --> requirement[pnpm 直接依赖与成员锁]
  select --> trusted[受信安装集合和默认引用]
  managed --> host[所选普通包入口]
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

每个入口默认只引入表内列出的能力。这里看运行时加载；[源码安装和链接](../development/setup.md#单独消费源码入口)、[制品交付](#从使用方式找到实现)分别核对。提出新依赖时，先用移除前后的对照说明哪个入口的什么结果会改变。

[Contracts](../../plugins/contracts/README.md) 的 `/values` 处理值和指针，`/json` 复制值和计算摘要。表中省略这两项基础操作。
它们与 `/slots`（识别嵌套调用）、`/plugin`（检查模块导出）都可独立于包根的动作模型使用。

| 使用入口 | 使用哪些能力 |
| --- | --- |
| 基础 CLI、文档读写、路径、原生进程、进程内事件投递、时间计算、统计、能力匹配 | 各自独立，不预设相互依赖 |
| [Schema](../../plugins/schema/README.md) 校验和任务预检 | 包根用 Ajv 校验已有值；`/preflight` 另用 Contracts 的 `/slots` 识别嵌套调用、`/plugin` 报告缺包 |
| DSL 展开清单 | 文档读写 |
| DSL 解析请求 | `/document` 读文本，不加载 Contracts；`/tasks` 按槽位展开任务；[`/request`](../../plugins/dsl/README.md#保留调度要求) 另用 Execution 校验调度策略 |
| [Inputs](../../plugins/inputs/README.md) 读取请求、准备附件 | `/invocation` 用 DSL 读文档、用 Contracts 检查动作名。准备附件用 DSL 展开任务和 Contracts 的 [`/local-inputs`](../../plugins/contracts/README.md#找到请求中的本地附件) 定位附件，读原件时才用 Paths 计算摘要 |
| Settings 的 `/schema` | 用 Schema 校验声明，按 [Paths 的包名规则](../../plugins/paths/README.md#检查包名)检查 `settings.id` |
| Settings 的 `/layers` | 声明校验、文档读写和路径解析；可用调用方传入的函数取默认值 |
| Settings 的 [`/explicit`](../../plugins/settings/docs/development.md#显式提供执行端) | 在分层解析上用 DSL 的 `/document` 读取请求，用 Contracts 校验回调动作名；Settings 核对授权，调用方提供执行函数 |
| Settings 默认入口 | 同样的取值与回调规则；默认按需用 Local 和 Execution 执行受信全局项目中的本地动作 |
| 动作声明读取 | 文档读写、DSL、Schema；与 Runtime 代码装配共用 Contracts 的 `/bindings` 读取选项、检查槽位 |
| 绑定已导入的模块 | [Actions 的 `/bind`](../../plugins/actions/README.md#直接绑定已导入的模块) 用 Contracts 的 `/plugin` 核对导出，沿用调用方提供的选项 |
| [Execution 执行单个动作或批次](../../plugins/execution/index.ts) | 用 Contracts 的 `/slots` 识别嵌套调用，用 Schema 预检输入、校验执行结果。有[资源或调度要求](../../plugins/execution/README.md#给批次加约束)时才加载调度器 |
| [Local 的 `preview` 和 `run`](../../plugins/local/index.ts)（不含 [`run --submit`](../../plugins/local/README.md#提交单个托管动作)） | 用 Inputs 读取输入，按清单或 `--config` 绑定动作。用 DSL 的 `/request` 展开请求，交给 Execution 的 [`executeBatch`](../../plugins/execution/README.md#预检和执行一批任务) 预览或执行，结果由 CLI 封装 |
| [Runtime 的 `/local`](../../plugins/runtime/local.ts) | [绑定应用函数](../../plugins/runtime/bindings.ts)后，直接用 Execution 的 [`/session`](../../plugins/execution/session.ts) 打开会话，不接入调度 |
| [Runtime 根入口](../../plugins/runtime/runtime.ts)和 [`/actions`](../../plugins/runtime/actions.ts) 的本地调用 | 根入口绑定应用函数，`/actions` 通过 Local 的 [`/open`](../../plugins/local/open.ts) 读取清单、按需绑定动作。两者都用 Execution 的 [`/local`](../../plugins/execution/local.ts) 打开会话，按需接入调度 |
| 调度器、受调度的执行 | 调度器使用调度内核；调度执行组合调度器与执行 |
| [Service 的触发规则](../../plugins/service/host/triggers.ts)、托管执行 | 用 Events 建立事件索引，用 Time 检查下次巡检时刻，通过 Execution 的 [`/triggers`](../../plugins/execution/triggers.ts) 加载内核触发器。托管执行还需调度、状态存储与恢复 |
| 服务端、客户端 | 各自使用通信契约，服务端另用托管执行。Remote 和 Service 的 Node 客户端按需查询槽位，用 Contracts 的 `/local-inputs` 识别本地输入 |
| [Events 的服务动作](../../plugins/events/README.md#向已有服务上报) | `observe` 在调用方取值；四个动作都由 Service 客户端发送管理请求 |
| [Sources 的 `/package-name`](../../plugins/sources/README.md#检查包绑定中的名称) | 非空文本和 Paths 的包名规则，不加载 DSL、选源或缓存 |
| 来源解析、依赖锁 | 来源解析使用文档读写和路径；依赖锁使用文档读写 |
| [pnpm 包管理](../../plugins/pnpm/README.md) | 用 Paths 检查随版包名、读写文件和取得工作区锁，另用 semver 和 yaml，不依赖 Sources |
| [受管选版与解释](../../plugins/launcher/managed/select.ts) | 用 Sources 的 `/project` 定位项目、pnpm 的 [`/requirements`](../../plugins/pnpm/README.md#读取直接依赖) 查直接声明与成员锁，按本部署的集合、默认引用和安装证据选版。解释到此为止；执行才交给所选包入口 |
| [独立管理入口](../../plugins/launcher/managed/admin.ts) | `status` 核验可选集合、已加入的安装与默认引用。只有 `prepare` 调用 pnpm 和 tar。预览复用选版逻辑，只读核对指定项目和 Home 的声明、锁和链接 |
| [确认与发布](../../plugins/launcher/managed/plan.ts) | 有变更时在部署独占锁内重验预览凭据、修订和输入。`add` 发布集合，首装先写初始引用；`switch` 和 `rollback` 只[替换部署的 `default.json`](../../plugins/launcher/managed/store.ts)，无需加载目标 JR |
| Manager 按需求搜索 | 来源解析、清单展开、公开入口查询和 [Capabilities 能力匹配](../../plugins/capabilities/README.md) |
| 安装与更新 | 来源解析、版本选择、依赖锁、包管理 |
| 独立入口构建、制包 | 各自使用依赖分析、编译、资源处理；制包另用包管理 |
| 离线交付、发行 | 离线交付使用依赖分析、资源、锁；发行使用版本选择和资源 |

## 从使用方式找到实现

| 需要的结果 | 从哪里开始 | 怎样确认没有多带能力 |
| --- | --- | --- |
| 在 Node 中调用笔记函数 | 直接导入 [text.mjs](../../examples/command-tree/text.mjs) | 不读清单，不经过 JR |
| 给函数加命令 | [CLI 命令树](../../plugins/cli/examples/command-tree/standalone.md)；清单也可直接指定模块 | [直接调用](../../tests/projects/module-command.test.ts)不运行同模块的动作钩子，改用 `$count` 才检查动作契约 |
| 运行已知的本地模块 | [解析命令目标](../../plugins/cli/target.ts)、[绑定模块](../../plugins/local/modules.ts) | [分步验证](../../tests/projects/independent-command.test.ts)：用已有选项调用 `loadModule` 不加载槽位解析、执行器或 DSL；用 `--config` 运行不加载清单和选源 |
| 读、调本地动作 | [Actions](../../plugins/actions/README.md) 的 `/read` 与主入口 | [逐项补齐依赖](../../tests/projects/actions-independent.test.ts)，只读时连业务模块也可移走 |
| 跨清单查找与调用 | [选源](../../plugins/sources/source.ts)、[按用途读取](../../plugins/declarations/manifest.ts)、[组合请求](../../plugins/local/requests.ts) | [只查动作](../../tests/projects/dependency-command.test.ts)不展开无关的命令引用；完整查看、构建和授权仍核对各自所需的全部声明 |
| 查询和分派命令 | [管理入口](../../plugins/manager/README.md)、[文档定位](../../plugins/declarations/documentation.ts) | [移开安装器和本地执行端](../../tests/installation/manager-independent.test.ts)后仍可查询、运行独立脚本；[定位文档](../../tests/execution/document.test.ts)时可移开校验器 |
| 先选宿主再找命令 | [受管分派](../../plugins/launcher/managed/dispatch.ts)、[部署脚本](../../scripts/prepare-managed.ts) | [比较直调、解释与实际入口](../testing/entrypoints.md#核对受管入口)，直调包不依赖受管部署，受管选版不执行项目内的 bin |
| 给应用选执行环境 | [Runtime](../../plugins/runtime/README.md) 根入口与 `/local`、`/actions`、`/remote`、`/service` | [只调用普通本地函数](../../tests/execution/independent-runtime.test.ts)无需调度内核；[按地址调用](../../tests/service/remote-client.test.ts)不启动实例 |
| 读取设置 | [选择入口](../../plugins/settings/docs/development.md#从-node-调用)与[执行取值请求](../../plugins/settings/docs/requests.md) | [移开 Local 和 Execution](../../tests/projects/settings-boundary.test.ts)，`/layers` 仍可合并普通值，`/explicit` 仍可用传入的函数执行请求；[随版包](../../tests/integrations/settings-package.test.ts)另验默认执行端 |
| 交付 | [制品目标选择](../../plugins/distribution/artifact.ts) | [构建普通脚本和静态资源](../../tests/distribution/independent-build.test.ts)不加载动作执行器、离线交付或服务端 |

按[入口分别验证调用、交付和维护](../records/decisions/261226-verify-independence-per-entry.md)。一个包可以同时提供[默认组合和单项能力](../records/decisions/261226-resolve-settings-actions-at-default-entry.md)。源码运行、构建和类型检查要分别核对依赖；消费制品时还要看实际内联和随包交付的内容。

### 哪些选择会增加依赖

- [事件投递](../../plugins/events/events.ts)和[时间计算](../../plugins/time/time.ts)独立可用。[Events 的 `/triggers`](../../plugins/events/index.ts) 和 [Time 的 `/triggers`](../../plugins/time/index.ts) 各自直接加载内核触发器，供 Runtime 实现[本地事件和计时](../../plugins/runtime/README.md#本地事件和计时)。
- Runtime 的[内存数据交接](../../plugins/runtime/docs/data.md#选择交接方式)可以直接传值或借用。订阅变化或增量交接时，内存提供方才需要事件流。
- [Remote](../../plugins/service/remote/README.md#按值提交新请求) 按地址提交，遇到本地来源键才展开任务检查槽位，调度交给服务校验。按实例名连接还需本机实例管理。
  用 [Inputs 检查或交接附件](../../plugins/inputs/README.md#决定是否允许读取)时，请求含 `schedule` 就需要 Execution。
- 托管端冻结动作时，要一并保存[延迟读取的资源](../../tests/hosting/host-bindings.test.ts)供原单恢复。
- 读锁不需要动作校验器。安装入口要在缓存锁落盘前校验外置契约，因此由[安装方](../../plugins/install/install.ts)提供校验步骤。构建制品时也不能只复制必装依赖，须按选用的入口[恢复本地可选链接](../../tests/distribution/root-manifest.integration.ts)。
- 构建时，检查组合请求需要展开槽位并校验调度策略。执行[作者请求](../../plugins/build/docs/artifacts.md)或[资源生成动作](../../plugins/build/docs/resources.md)才需要本地动作执行器。
  从源码编译[命令树默认运行时](../../plugins/build/README.md#在-node-中只构建一条命令)要有调度内核源码，单独构建普通脚本则不需要。

默认 JR 如何选用这些入口，见[根清单和实现分工](assembly.md#维护根清单)。业务项目也可自行组合，例如[判题工具](../../plugins/extensions/system-one/examples/system-one-composition.md)用回调选择发送和统计实现。
