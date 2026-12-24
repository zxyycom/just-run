# 浏览插件与项目

按任务找[内置能力](#内置能力)或[可选项目](#可选项目)。已知名称时，先[选择查询范围](#选择查询范围)；手里只有构建好的 `.mjs` 时，直接[查询独立制品](#查询交付的命令和来源)。

要在终端直接使用，查命令的参数和示例。要在请求中复用其中一步，查提供方公开的动作和输入输出契约。例如[笔记项目](../examples/command-tree/jr.yaml)的命令是 `notes count`，供[编辑器引用](../README.md#在另一个项目里复用)的动作是 `count`。

## 内置能力

| 要做什么 | 如何使用 |
| --- | --- |
| 声明多级命令 | 在 `exports.cli` 写[签名和选项](cli/README.md)，无需引入 `cli` 项目 |
| 管理插件设置 | 用 [`global-jr settings list`](settings/README.md) 查插件标识和别名，查当前项目加 `--project .`。按插件[填写配置](settings/README.md#从模板开始)，或为多个插件[共用一个值](settings/README.md#共用一个值) |
| 读取 YAML 或 JSON | 按[文件格式](../docs/execution/requests.md#文件格式)解析文本。清单和请求中的[引用与合并](../docs/execution/requests.md#引用与合并)由 DSL 插件展开 |
| 在清单中复用命令 | 文档内用 [`$/defs/…`](../docs/projects/manifest.md#复用声明)，跨项目用 [`别名#cli/命令` 挂载命令树](../docs/projects/commands.md#组合已有命令)，`call: $count` 调用动作 |
| 在组合请求里读输入 | 用局部动作 [`$input`](../docs/plugins/binding.md#项目入口) 读取命令参数或调用者传入的值 |
| 根据 TypeScript 声明生成帮助和校验规则 | 构建时读取动作的 [`declaration`](../docs/plugins/contracts.md#从声明生成帮助和校验规则) |
| 构建与发布 | [`pack` 交付插件包，`build` 构建独立命令，`publish` 生成 JR 发行清单](../docs/distribution/build.md) |
| 管理依赖和命令 | [`add` 接入目录或包，`use` 启用 JR 发行版](../docs/installation/start.md#安装项目)，[`link` 另行部署全局短命令](../docs/installation/commands.md#管理独立命令)；[组合随版工具动作](#组合随版工具动作) |
| 在终端托管一批请求 | `global-jr batch` [提交和查询](../docs/hosting/batches.md#根据回执继续)，`global-jr service` [管理服务](../docs/hosting/management.md#管理服务) |
| 在另一个项目里读取回执 | 引用完整发行版随附的[客户端项目](just-run/service/jr.yaml)，调用 [`request` 或 `query`](../docs/hosting/batches.md#用动作提交和查询)。[离线试跑](../examples/README.md#两个项目共用一次提交) |
| 在常驻实例启用动作和规则 | [配置实例](../docs/service/instances.md)后用 `service manage preview-attach` 检查[项目入口](../docs/service/attachments.md#接入监测项目试跑余额提醒)，由管理员确认修订 |
| 订阅、上报事件或计算下次巡检时间 | 引用完整发行版的 [events](events/jr.yaml) 或 [time](time/jr.yaml) 项目，见[订阅和上报](../docs/service/attachments.md#订阅和上报)。仅需进程内回调时用 [Node 库](../packages/runtime/README.md#本地事件和计时) |

## 组合随版工具动作

运行 `global-jr check`，将下例的 `/安装根` 换成完整 JR 的 `readme` 所在目录。完整安装随附同版的[构建动作](build/jr.yaml)和[项目管理动作](just-run/project/jr.yaml)；单独复制入口文件不会带走它们。把下面的绑定写入工具项目的 `jr.yaml`：

```yaml
plugins:
  make: /安装根/plugins/build/jr.yaml
  manage: /安装根/plugins/just-run/project/jr.yaml
```

在工具项目中核对两份声明的 `directory`、`version` 和 `entries`，再按提供方的原名查单个动作：

```sh
global-jr project info make --project .
global-jr project info manage --project .
global-jr plugin info build --alias make --kind action --project .
```

按[插件包前提](../docs/distribution/package.md#交付可组合的插件包)准备作者项目、Bun、pnpm 11.9.0 和 tar。将以下请求保存为工具项目中的 `pack.yaml`，换成实际路径后执行 `global-jr run pack.yaml`：

```yaml
run: {$make.build: {target: pack, project: /作者目录, out: /输出目录/tool.tgz}}
```

要接入制品，把首项的 `result.path` 填入下例的 `target`，用 `project` 指定使用方目录。保存为 `add.yaml`，在工具项目中运行 `global-jr run add.yaml`：

```yaml
run: {$manage.add: {target: /输出目录/tool.tgz, project: /使用方目录}}
```

要在一个请求中完成这些步骤，用父动作[选择构建目标](../docs/distribution/build.md#在请求中选择构建目标)，再[接入并查询](../docs/installation/start.md#在请求中组合管理动作)；未处理的失败会中止后续调用。接入不创建全局短命令；需要时另行[链接和配置 PATH](../docs/installation/commands.md#管理独立命令)。只供作者命令使用的绑定放入 [`devPlugins`](../docs/plugins/binding.md#项目入口)。

## 可选项目

下表列出可选项目的命令或动作，不代表当前环境已经安装。先[查当前项目](#选择查询范围)的实际挂载名和依赖别名，再按插件手册准备所需环境。

媒体项目可单独接入或[组合使用](../examples/media/README.md)。其中音频、视频、图像和绘图动作默认逐次启动 Python；在同一 Node 应用中连续串行调用时，可以[用源码复用进程](../docs/plugins/native-processes.md#用同一个动作比较)。

| 需求 | 项目与入口 | 使用说明 |
| --- | --- | --- |
| 在 YAML 组合请求中解析命令行参数 | [CLI](cli/jr.yaml) 的 `command` 动作 | [传入原始参数数组](cli/README.md#在组合请求中解析参数) |
| 查看 CPU、内存和 GPU，连续记录性能 | [System Monitor](system-monitor/jr.yaml) 的 `systemSnapshot`、`systemSeries`、`systemWatch`、`systemRecord` | [快照、短时取数、原单刷新与分块记录](system-monitor/README.md) |
| 读取 Windows Verge 服务模式的连接摘要 | [Mihomo](mihomo/jr.yaml) 的 `mihomoSummary` | [只读摘要与 Node 观测](mihomo/README.md) |
| 查询本机网关账户、转发已编码请求 | [Magpie](magpie/jr.yaml) · `jr-magpie`、`native` | [账户选择与显式发送](magpie/README.md) |
| 对文本或媒体判题，自选发送和统计动作 | [System One](system-one/jr.yaml) · `system-one` 命令与默认动作 | [离线检查与执行](system-one/README.md) |
| 比较图片、定位原件、查颜色或运动 | [Image Kit](image-kit/jr.yaml) · `image` | [拼版与回查](image-kit/README.md) · [画质、近重复与光流](image-kit/measurements.md) |
| 从实验表、向量或频谱绘图 | [Plot Kit](plot-kit/jr.yaml) · `plot` | [绘图](plot-kit/README.md) · [共轴比较与单位](plot-kit/README.md#多份数据共轴比较) |
| 初筛切镜、补取邻帧或截短片 | [Video Kit](video-kit/jr.yaml) · `video` | [按实际时点复看](video-kit/README.md) · [凭回执补帧](video-kit/README.md#凭回执补帧) |
| 测量电平、起音、频谱和声画时差 | [Audio Kit](audio-kit/jr.yaml) · `audio` | [分声道取样](audio-kit/README.md) · [单点与多点](audio-kit/README.md#jr-请求与对点) |
| 盲选图片、明选方案、收回批注 | [Pick Board](pick-board/jr.yaml) · `pick` | [本机评选](pick-board/README.md) · [新一轮盲选](pick-board/README.md#另开一轮盲选) · [批注与缺图](pick-board/README.md#图片批注与缺图) |
| 通过私有 Cloudflare R2 分享文件或 JR 附件，凭回执取回单件 | [Object Store](object-store/jr.yaml) · `object` | [命令与配置](object-store/README.md) · [凭回执取回](object-store/README.md#取回单件) · [Node 客户端](object-store/integration.md#在受信-node-进程内出链) · [JR 项目接入](object-store/integration.md#接入插件包) |

从[本机安装目录](../docs/installation/start.md#查阅本机文档)查已接入项目的说明和样例。源码项目可单独试用或[打包给其他项目](../docs/distribution/package.md#交付可组合的插件包)。绑定自己的动作见[插件开发](../docs/plugins/binding.md)。

## 选择查询范围

用 `jr --help` 看当前命令，`global-jr --help` 看全局管理命令。只有 JR 单文件时，先[准备两个入口](../docs/installation/start.md#运行-jr)。用 `project` 查项目和依赖别名，`plugin` 查公开命令和动作。已知名称时直接用 `info`。

| 要查什么 | 列表 | 详情 |
| --- | --- | --- |
| 当前项目的公开入口 | `global-jr plugin list --project .` | `global-jr plugin info <入口名> --project .` |
| 全局依赖提供的命令 | `global-jr plugin list` | `global-jr plugin info <命令名>` |
| 当前项目的直接依赖 | `global-jr project list --project .` | `global-jr project info <别名> --project .` |
| 直接依赖的公开动作 | `global-jr project info <别名> --project .` 的 `entries` | `global-jr plugin info <原动作名> --alias <别名> --kind action --project .` |
| 全局已接入的项目 | `global-jr project list` | `global-jr project info <别名>` |
| 指定源里能取得的入口 | `global-jr plugin list --source local` | `global-jr plugin info <入口名> --source local` |
| 指定源里能取得的项目 | `global-jr project list --source local` | `global-jr project info <项目名> --source local` |
| 独立命令树文件 | 用作者提供的原导出名 | [`global-jr plugin info notes --artifact ./notes.mjs`](#查询交付的命令和来源) |

**项目范围**：项目提供 `plugin` 管理命令时，`jr plugin list` 默认查最近项目。项目查询时 `--project .` 要求当前目录有 `jr.yaml`，在子目录用 `--project <项目根目录>`。查同一来源已下载的另一版 JR 发行依赖时，在 `plugin list` 或 `plugin info` 上加 [`--version 别名@版本`](../docs/installation/releases.md#临时试用)。

**全局范围**：默认全局环境的 `plugin list` 列出依赖提供的命令。若 `JR_HOME/jr.yaml` 自定义了命令，则按该清单的公开入口查询。例如，在笔记目录用 [`global-jr add .` 联调](../docs/installation/dependencies.md#直接使用源码和包)后，用 `global-jr project info notebook` 查项目，用 `global-jr plugin info notes` 查命令，运行 `global-jr notes count "Quick start"` 得到 `11`。

全局子命令优先。工具与管理命令重名时，用 [`global-jr project run <依赖别名> <命令名> …`](../docs/installation/start.md#调用全局工具) 指定工具。

**指定源**：`project` 和 `plugin` 的 `list`、`info` 可用 `--source` 查一个[已配置的源](../docs/installation/releases.md#默认目录与自定义源)，与 `--project` 互斥。HTTPS 源会读取索引和发行清单，外置 Schema 保留引用。查源只读发行声明；要逐层查子命令，取得实际制品后再查。选定后按项目名和源名[启用工具](../docs/installation/releases.md#按名称安装)，或[在使用方中声明依赖](../docs/installation/releases.md#在本地项目中按名称声明依赖)供本地请求调用。

查询不补装依赖、不加载业务模块、不执行示例。要查私有绑定和作者命令，用 [`global-jr project inspect [file]`](../docs/projects/create.md#读取展开后的清单)。要核对实际调用的输入，再对受信项目[预览请求](../docs/execution/overview.md#从请求得到结果)，预览会加载模块。

## 区分提供方和使用方

`plugin info` 默认按当前范围的实际名称查。加 `--alias` 时只查指定的直接依赖，填提供方的原公开名。查询时 `--alias`、`--source`、`--version` 三者最多选一个。

例如在[联调示例](../examples/plugin-package.md#从源码联调到插件包)的 `app/`，使用方只公开了 `review`。按以下顺序查明提供方和调用方式：

```sh
global-jr project info lib --project .
global-jr plugin info route --alias lib --kind action --project .
global-jr plugin info review --path "check echo" --project .
jr review check echo --help=cli
```

第一条列出 `stamp`、`echo`、`route`，并给出提供方的 `defaultAction: route`。第二条按**依赖公开名**查到 `lib.route`，请求也能用 `$lib`。第三条按**使用方实际挂载名**查询，与第四条对应。使用方有显式 `exports` 时，按别名查询命令返回提供方目录 `directory` 和该目录下的用法，不能据此认定使用方也导出了同名命令。

## 查询交付的命令和来源

先查根命令，按 `commands` 中的名称或别名逐层查。`--path` 只写根命令以后的词，多级路径用空格分隔。以[笔记项目](../examples/command-tree/jr.yaml)为例，按手里的内容选一组命令。前两条从 JR 根目录执行：

```sh
global-jr plugin info notes --project "./examples/command-tree"
global-jr plugin info notes --project "./examples/command-tree" --path "title format"

# 已将构建产物移动并改名，仍用原导出名
global-jr plugin info notes --artifact "./moved tool/renamed.mjs" --path "title format"

# 已在当前全局环境启用发行版
global-jr plugin info notes --path "title format"
```

**独立制品**：`--artifact` 只用于 `plugin info` 查询独立命令树的 `.mjs` 文件。即使文件改名，也填原导出名。可以加 `--path` 或 `--kind cli`，不能与 `--project`、`--alias`、`--version`、`--source` 或 `--kind action` 并用。查询按需读取内嵌描述，每层上限 8 MiB。复制时保留资源的相对布局。

已启用的发行版按运行时的名称和锁选取制品。带结构化描述的独立命令也能查子命令；普通脚本或旧制品缺少描述时，可查看受信命令的 `--help`，或取得带描述的版本。要用 `别名#cli/命令` 重新挂载，选[源码或插件包](../docs/installation/dependencies.md#直接使用源码和包)。

## 读取查询结果

`plugin list` 返回入口摘要数组。按 `kind`（`cli` 或 `action`）、`name`、`project` 和 `version` 定位入口，`description` 说明用途。查源时还有 `source`。

`project info` 的 `entries` 列出提供方的命令和动作。按声明读取 `defaultCli`、`defaultAction` 和 `defaultService`，分别表示默认命令树、动作和服务入口。查本地服务声明用 [`global-jr project inspect <提供方清单>`](../docs/projects/manifest.md#声明服务入口)；通过使用方别名接入时查[接入预览](../docs/service/attachments.md#选择实现与换版)，实际启用情况查 [`global-jr service manage inspect`](../docs/hosting/management.md#管理服务)。

查已接入的项目时，`alias` 对应使用方清单里的别名，`directory` 指向[本机资料](../docs/installation/start.md#查阅本机文档)所在的实际目录。路径引用的 `source` 是清单路径；JR 发行依赖显示源名或清单地址；包依赖显示 `pnpm:包名`，另有实际的 `packageVersion`，不一定等于 JR 清单的 `version`。

`plugin info` 只匹配一项时返回对象；命令和动作同名或多个项目命中时返回数组。用 `--kind cli` 或 `--kind action` 消除同名歧义；`--path` 隐含 `cli`。字段按声明提供：

| 要看什么 | 读取什么 |
| --- | --- |
| 实际名称与来源 | `name` 是查询范围内的入口名。`declaration` 给出原项目、版本、声明名和规范路径；命令挂载还会标明别名、原路径 |
| 结构化命令 | `invocation` 给出当前入口的调用方式；`path`、`aliases` 和 `commands` 列出路径、别名和直接子命令。参数看 `mode`、`syntax`、`positional`、`options`、`exclusive`；文件和管道的用法看 `help` 与 `examples` |
| 动作 | `schema`、`resultSchema`、`callbacks`、`slots`、`opaque`、`readOnly`、`uses`。没有声明的约束不猜测。按[笔记示例](../docs/projects/create.md#从查询结果替换回调)替换一步 |
| 试用输入 | `help` 与该节点的 [`examples`](../docs/projects/create.md#查公开入口) |
| 调用目标 | `binding` 标明模块、请求或命名动作，只公开可对外引用的动作名。`location.environment` 是绑定清单路径或构建时已固定的 `embedded` |
| 实际制品 | `location.entry`、`project` 和 `version` 确认 JR 选中的入口，PATH 中同名工具的优先级由终端决定。共享制品返回 `location.invokedAs` 时，直接用 Node 启动前将 `JR_INVOKED_AS` 设为该值 |
| 随包资源 | 把 `resources` 的相对路径接到 `resourceRoot` 下再传给命令。生成式资源的完整清单以[打包或构建结果](../docs/distribution/resources.md#核对公开资源)为准 |

在[笔记项目](../examples/command-tree/jr.yaml)中，用 `global-jr plugin info count --project .` 查动作的输入约束，用 `jr notes count --help` 查命令参数。要看 `format` 的对象示例，用 `jr notes title format --help`；要复制命令，改用 [`--help=cli`](cli/README.md#给命令写帮助和示例)。
