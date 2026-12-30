# 维护根清单

[JR 根清单](../../jr.yaml)决定把哪些能力接到 `jr` 和 `global-jr`、哪些请求只供仓库维护、完整发行版另带哪些资源。要在自己的项目里复用其中一项，直接[按用途找插件](../../plugins/README.md)。

| 要改什么 | 从根清单的哪里查起 |
| --- | --- |
| 启动后去哪找命令 | `defaultCli` 和 `buildRuntime` 选择[启动参数](#区分两个启动入口) |
| 用户能调用的子命令 | `exports.cli` → `$/defs/cli` → `commands.$merge`，按 `plugins` 中的别名[追到声明方](#追踪一条公开命令) |
| 同名工具如何调用、管理命令操作谁 | 从根树的 `call: $package.invoke` 和 `package#cli` 区分[分派和操作目标](#核对命令分派和操作目标) |
| 仓库自己的工作流 | 顶层 `commands` 指向[作者请求](#维护作者请求)，与命令树内的 `commands` 不同 |
| 交给安装者的文件 | 按[普通 Node 包和完整构建](#核对随版内容)分别追踪运行入口和资料 |

新增[清单字段](../composition/manifest.md)时，按[输入位置约定](../records/decisions/261225-locate-plugin-inputs-by-convention.md)说明路径、用途、读取方和省略时的行为，核对重名与复用。JR 选择交给插件的数据，格式和校验由插件定义。
按[范本选择原则](../records/decisions/261217-treat-jr-yaml-as-a-project-example.md)先在[普通项目](../../examples/command-tree/jr.yaml)试用，避免让项目依赖 JR 自己的启动和发行配置。

## 区分两个启动入口

`jr` 和 `global-jr` 导出同一棵命令树。普通 Node 包为两个命令分别生成 `bin` 入口，各自设置 `JR_INVOKED_AS` 并调用[源码启动逻辑](../../plugins/launcher/source.ts)。
完整构建则共用 `just-run.min.mjs`。`defs.runtime` 从[构建包](../../plugins/build/package.json)取 `./standalone` 作为运行时，从[启动包](../../plugins/launcher/package.json)取根入口作为启动模块。

[源码入口](../../plugins/launcher/source.ts)从宿主清单的 `buildRuntime` 取启动参数，由 Declarations [校验选中的配置](../../plugins/declarations/command-runtime.ts)。
源码和[共用文件的制品](../../plugins/build/docs/standalone.md#输出文件与入口选择)都按 `JR_INVOKED_AS` 选导出名，未指定时用 `defaultCli: jr`。两者调用 Launcher 的 [`start`](../../plugins/launcher/README.md#让源码和制品共用启动策略)：

- `jr` 传 `options.environment: nearest`，从工作目录向上找最近的项目。没有项目才选全局，项目缺某条命令不会回退。
- `global-jr` 传 `global`，跳过本地项目。选到全局环境后，若全局清单不存在或未自定义命令，使用 JR 的默认命令树。

两个入口的 `options.node` 都取自[根包](../../package.json)的 `engines.node`，供 `launcher#cli` 的 [`check`](../../plugins/launcher/check.ts) 用 semver 校验。`guide#cli` 挂载的 [`skill`](../../skills/just-run/jr.yaml) 则输出随版使用说明。

[Launcher](../../plugins/launcher/start.ts) 把本次启动文件 `launcherEntry` 留给自检和资源定位。给源码或包[创建短命令](../../plugins/install/docs/commands.md#管理独立命令)时，宿主另传 `globalLauncherEntry`：

- [普通包的两个 bin](../../scripts/prepare-node-project.ts) 默认指定同包的 `bin/global-jr.js`。受管入口显式[要求跟随](../../plugins/install/docs/commands.md#让短命令跟随默认版)时，改传部署的 `bin/global-jr`。
- [源码主入口](../../plugins/launcher/main.ts)指定自身。[共用单文件](../../plugins/build/composition.ts)提供启动配置，Launcher 能确认 JR 版本且 `global-jr` 选用 `global` 时，才从该配置选取单文件自身。

[Manager](../../plugins/manager/index.ts) 优先选[随版动作](../../scripts/tool-actions.ts)固定的 `import.meta.jrLauncher`，否则选宿主的 `globalLauncherEntry`。所选路径传给 Install 的 `launcherEntry`。

## 追踪一条公开命令

以 `run` 为例。[准备源码环境](../development/setup.md#从本仓运行)后，在 JR 根目录比较帮助、[公开入口及绑定](../../plugins/manager/docs/query.md#读取查询结果)和[展开的清单](../../plugins/manager/docs/query.md#读取展开后的清单)：

```sh
bun run just-run run --help
bun run just-run show jr --path run --kind cli --in .
bun run just-run inspect plugins/local/jr.yaml
```

1. **找声明**。`show` 返回 `provider: just-run`，但 `declaration.provider` 和 `binding.provider` 都是 `jr-local`。
   根树通过 `local#cli` 挂载 `run <target> [input]`。要改签名、帮助或 `call: $run`，改[本地执行清单](../../plugins/local/jr.yaml)。
2. **找调用目标**。[CLI](../../plugins/cli/syntax.ts) 解释签名，[命令分派](../../plugins/local/command.ts)按声明所在的清单解析目标。`inspect` 可见 `exports.actions.run` 指向 [`./index.ts#run`](../../plugins/local/index.ts)。这是处理请求的动作，不是请求里要调用的业务动作。
3. **找业务动作**。Inputs [读取请求](../../plugins/inputs/invocation.ts)，Local [选择动作来源](../../plugins/local/open.ts)并[准备绑定](../../plugins/local/requests.ts)。因此 `global-jr run` 虽由全局提供命令，默认仍从最近项目找业务动作。来源选项见[从目录找到入口](../composition/invocation.md#从目录找到入口)。

按清单运行时，DSL [展开请求](../../plugins/dsl/request.ts)，Local 按 Contracts 的[槽位约定](../../plugins/contracts/slots.ts)找出嵌套调用，Schema 做[任务预检](../../plugins/schema/preflight.ts)。本地批次、[托管端](../../plugins/service/host/host.ts)和 [Node Runtime](../../plugins/runtime/runtime.ts) 共用[执行层](../../plugins/execution/index.ts)，需要调度时由[调度适配](../../plugins/execution/scheduling/scheduler.ts)接入独立内核。

`service#cli` 的 [`batch submit`](../../plugins/service/jr.yaml) 也用 Inputs 读请求，但由[服务客户端](../../plugins/service/client.ts)按授权准备本地附件，业务动作交服务执行。命令的标准输出、错误和退出码按 CLI 的[终端协议](../../plugins/cli/terminal.ts)返回。

## 核对命令分派和操作目标

默认根树先匹配挂载的子命令。命令名未匹配时，`argv: true` 将[剩余参数](../../plugins/cli/docs/inputs.md#转交原始参数)交给 `$package.invoke`。[管理插件](../../plugins/manager/jr.yaml)按当前命令环境[分派](../../plugins/manager/dispatch.ts)。要绕开同名子命令，用 `exec --from` [点名直接依赖](../../plugins/manager/docs/query.md#调用直接依赖的命令)。

[单用 Manager](../../plugins/manager/README.md#准备源码依赖) 可以查入口和运行独立脚本。为支持完整命令树，[Launcher](../../plugins/launcher/package.json) 把 [Manager 按操作选用的包](../../plugins/manager/README.md#哪些操作还要补依赖)列为生产依赖。分包安装后要从[实际导入方核对链接](../../plugins/launcher/README.md#在-node-中选择启动方式)。

- **分派**：Launcher 用 Local 运行默认命令树。Manager 也用 Local 运行结构化命令和 YAML 请求；命中顶层 `commands` 时，由 [Build](../../plugins/build/author.ts) 选出请求，再交给 Local 执行。
- **查询**：`package#cli` 的 `deps`、`show` 和 `search` 由 Manager [选择目标项目](../../plugins/manager/target.ts)。
  跨清单查询和调用都由 Sources [定位依赖](../../plugins/sources/source.ts)，涉及发行版本时核对[发行契约](../../plugins/sources/release.ts)和[本地锁与缓存](../../plugins/sources/cache.ts)。
- **搜索**：[Manager](../../plugins/manager/search.ts) 用 Declarations [列出入口](../../plugins/declarations/discovery.ts)，按别名合并声明。
  一次搜索复用 [Capabilities 的 `capabilityMatcher`](../../plugins/capabilities/README.md#在-node-中匹配) 逐项匹配，由 Manager [按状态筛选](../../plugins/manager/docs/search.md#读懂匹配结果)。点查动作才由 Actions [读取契约](../../plugins/actions/read.ts)。
- **安装**：Manager 解析使用方，[Install](../../plugins/install/install.ts) 核对清单所在目录，防止项目写入共用全局锁和包目录。全局变更按原绑定和完整脚本协调受影响的链接。
  包操作交给 [pnpm](../../plugins/pnpm/pnpm.ts)；从受信作者目录安装时，Manager 提供[内置构建与本地发行](../../plugins/build/author.ts)，不分派作者的同名请求。
- **设置**：根清单另挂 [`settings#cli`](../../plugins/manager/settings.yaml)。Manager [发现设置声明](../../plugins/manager/settings-discovery.ts)，`--in` 选项目，`--scope` 选写入层。管理命令不执行取值请求，使用设置的入口调用 [Settings 取值](../../plugins/settings/docs/requests.md)。

## 维护作者请求

`builder#cli` 通过 [Distribution](../../plugins/distribution/jr.yaml) 挂载 Build 的 `build`、`pack` 和 `publish`，另接 `bundle`。JR 根清单没有接管这四条命令。
前三条优先执行[同名作者请求](../../plugins/build/docs/artifacts.md#作者请求与内置实现)，[`bundle` 只在指定 `--in` 时查作者请求](../../plugins/distribution/README.md#用已有制品制作离线包)。

顶层 `commands` 选择[文档审阅](../../requests/docs.yaml)、[启动测量](../../requests/measure-startup.yaml)和[正式发行](../../requests/release.yaml)等请求。作者请求与普通请求共用 `plugins`。仅供开发的绑定用 [`dev: true`](../composition/manifest.md#运行依赖与作者命令) 默认排除在交付之外。

例如 `commands.release` 选中的请求用 `$input` 把清单路径和参数交给 [`prepareRelease`](../../scripts/release.ts)。它通过 `builder` 的动作回调核对联动版本、构建、本地发行、离线打包并生成和复核摘要。

发行请求的 `build` 和 `bundle` 回调都绑定 [`$builder.build`](../../plugins/distribution/artifact.ts)，直接执行内置目标。前者调用 [Build](../../plugins/build/README.md#在-jr-中使用)，后者传 `target: bundle` 才加载 [Delivery](../../plugins/delivery/bundle.ts)。验收见[本机复验候选](../development/releasing.md#本机复验候选)。

## 核对随版内容

### 普通 Node 包

[`build:node`](../development/build.md#将-jr-作为普通-node-项目制包) 从根清单和[工具清单](../../scripts/tool-actions.ts)收集运行入口，保留相对布局。
[模块转换](../../scripts/node-modules.ts)逐文件生成 JS，改写仓库内引用，把外部运行依赖写入包清单。pnpm 负责制包和安装。
核对[工具绑定](../composition/tools.md#绑定普通-node-包中的工具动作)时，区分模块路径与[共用的资料路径](../development/documentation.md#准备随版资料)。

### 完整构建

根清单用 [`resources.call`](../../plugins/build/docs/resources.md) 调用[资源准备脚本](../../scripts/resources.ts)。这一步会执行作者代码。随版内容由构建选择，不按 `plugins/extensions/` 目录或开发依赖清单推断。

- **共享模块**：[工具动作脚本](../../scripts/tool-actions.ts)把声明查询、构建与管理动作编入 `plugins/tool-actions.mjs`。
  JR 统一准备这些工具的资料，不运行它们的资源生成器。
- **构建动作**：安装版 `plugins/build/jr.yaml` 来自 [Distribution](../../plugins/distribution/jr.yaml)。脚本按清单目录定位模块，因此用本地 [`actions.ts`](../../plugins/distribution/actions.ts) 从 Build 公开入口转导
  `imports`、`version`、`publishFeed`（动作 `publish`）和 `checksums`。
- **独立目录**：Python 和 Rust 客户端、Capabilities、Events、Time 和服务客户端各自交付模块和资源。服务清单只选请求、查询和执行控制动作。
  [事件动作](../../plugins/events/actions.ts)随 Events 交付，复用 [Service 客户端](../../plugins/service/client.ts) 的通信实现。
- **安装和启动脚本**：从 [Delivery 的公开导出](../../plugins/delivery/package.json)取 `./install` 和 `./start` 的路径，分别编译为 `install.mjs` 和 `app-start.mjs`，不在构建进程中导入执行。
- **说明和示例**：按[随版资料映射](../development/documentation.md#准备随版资料)核对本地链接及示例依赖。

共享模块和独立目录的动作清单都由 `actionManifest` 生成。项目版本取本次 JR 构建版本，保留提供方和所选动作的说明、示例及扩展字段。[在安装目录核对列表和详情](../composition/tools.md#核对-jr-随版动作)。

- 只公开选中的动作，原默认动作未入选时移除 `defaultAction`。命令由 JR 根树提供，动作清单移除源码绑定、作者命令、构建配置和本机部署。
- 声明了[插件设置](../../plugins/settings/docs/development.md#选择字段声明)时，内联外置 Schema；省略 `settings.id` 时写入提供方的包名。

按实际[调用入口](dependencies.md#直接依赖基线)审阅依赖。[仓库请求](../../requests/boundaries.yaml)组合声明引用和模块导入，按[报告字段](../../plugins/extensions/project-review/README.md#读报告)区分运行、构建和开发引用。目录外引用是线索，独立交付仍须在[隔离目录](../testing/strategy.md#隔离与证据)中复跑。
