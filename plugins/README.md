# 浏览插件与项目

用 `jr --help` 看当前命令、`global-jr --help` 看全局管理命令，查全局依赖提供的命令用 `global-jr plugin list`。只有单文件时，先[准备两个入口](../docs/installation.md#运行-jr)。要了解 JR 提供什么，见[内置能力](#内置能力)和[可选项目](#可选项目)。

- 要读本地清单，包括私有绑定和作者命令，用 [`global-jr project inspect [file]`](../docs/projects.md#读取展开后的清单)。
- 要查公开命令或动作，用 `plugin list` 找名称，已知名称时直接查 `plugin info`。要核对本次调用的实际输入，再对受信项目[预览请求](../docs/how-it-works.md#从请求得到结果)。
- 要查项目来源、版本和公开入口摘要，用 `project list` 和 `project info`。

## 选择查询范围

| 要查什么 | 列表 | 详情 |
| --- | --- | --- |
| 当前项目的公开入口 | `global-jr plugin list --project .` | `global-jr plugin info <入口名> --project .` |
| 全局依赖提供的命令 | `global-jr plugin list` | `global-jr plugin info <命令名>` |
| 当前项目的直接依赖 | `global-jr project list --project .` | `global-jr project info <别名> --project .` |
| 直接依赖的公开动作 | `global-jr project info <别名> --project .` 的 `entries` | `global-jr plugin info <原动作名> --alias <别名> --kind action --project .` |
| 全局已接入的项目 | `global-jr project list` | `global-jr project info <别名>` |
| 指定源里能取得的入口 | `global-jr plugin list --source local` | `global-jr plugin info <入口名> --source local` |
| 指定源里能取得的项目 | `global-jr project list --source local` | `global-jr project info <项目名> --source local` |

**项目范围**：项目提供 `plugin` 管理命令时，`jr plugin list` 默认查最近项目。查询时 `--project .` 要求当前目录有 `jr.yaml`，在子目录用 `--project <项目根目录>`。查已下载的另一版 JR 发行依赖时，可加 [`--version 别名@版本`](../docs/installation.md#安装与选版)。查询不会补装缺失的依赖。

在[笔记项目](../examples/command-tree/jr.yaml)中，用 `global-jr plugin info count --project .` 查动作的输入约束，用 `jr notes count --help` 查命令参数。要看 `format` 的对象示例，用 `jr notes title format --help`；要复制命令，改用 [`--help=cli`](cli/README.md#给命令写帮助和示例)。

**全局范围**：默认全局环境的 `plugin list` 列出依赖提供的命令。若 `JR_HOME/jr.yaml` 自定义了命令，则按该清单的公开入口查询。例如，在笔记目录用 [`global-jr add .` 联调](../docs/installation.md#直接使用源码和包)后，用 `global-jr project info notebook` 查项目，用 `global-jr plugin info notes` 查命令，运行 `global-jr notes count "Quick start"` 得到 `11`。

全局子命令优先。工具与管理命令重名时，用 [`global-jr project run <依赖别名> <命令名> …`](../docs/installation.md#调用全局工具) 指定工具。

**指定源**：`plugin list` 和 `plugin info` 的 `--source` 只查一个[已配置的源](../docs/installation.md#默认目录与自定义源)，与 `--project`、`--version` 分别互斥。HTTPS 源会读取索引和发行清单。查询不安装制品或加载目标模块，外置 Schema 保留引用。选定工具后，按项目名和源名[启用](../docs/installation.md#按名称安装)。要在本地请求中调用动作，需在[使用方项目中声明依赖](../docs/installation.md#在本地项目中按名称声明依赖)。

### 读取查询结果

`plugin list` 返回入口摘要数组。按 `kind`（`cli` 或 `action`）、`name`、`project` 和 `version` 定位入口，`description` 说明用途。查源时还有 `source`。

`project info` 的 `entries` 列出提供方的命令和动作。按声明读取 `defaultCli`、`defaultAction` 和 `defaultService`，分别表示默认命令树、动作和服务入口。查本地服务声明用 [`global-jr project inspect <提供方清单>`](../docs/projects.md#声明服务入口)；通过使用方别名接入时查[接入预览](../docs/attachments.md#选择实现与换版)，实际启用情况查 [`global-jr service manage inspect`](../docs/hosting.md#管理服务)。

查已接入的项目时，`alias` 对应使用方清单里的别名，`directory` 指向[本机资料](../docs/installation.md#查阅本机文档)所在的实际目录。路径引用的 `source` 是清单路径；JR 发行依赖显示源名或清单地址；包依赖显示 `pnpm:包名`，另有实际的 `packageVersion`，不一定等于 JR 清单的 `version`。

例如在[联调示例](../examples/README.md#从源码联调到插件包)的 `app/`，使用方只公开了 `review`。按以下顺序查明提供方和调用方式：

```sh
global-jr project info lib --project .
global-jr plugin info route --alias lib --kind action --project .
global-jr plugin info review --path "check echo" --project .
jr review check echo --help=cli
```

第一条列出 `stamp`、`echo`、`route`，并给出提供方的 `defaultAction: route`。第二条按**依赖公开名**查到 `lib.route`，请求也能用 `$lib`。第三条按**使用方实际挂载名**查询，与第四条对应。`--alias` 只选直接依赖，不与 `--source`、`--version` 并用。使用方有显式 `exports` 时，按别名查询命令返回提供方目录 `directory` 和该目录下的用法，不能据此认定使用方也导出了同名命令。

`plugin info` 只匹配一项时返回对象；命令和动作同名或多个项目命中时返回数组。用 `--kind cli` 或 `--kind action` 消除同名歧义；`--path` 隐含 `cli`，只写根名以后的命令词。字段按声明提供：

| 要看什么 | 读取什么 |
| --- | --- |
| 实际名称与来源 | `name` 是查询范围内的入口名。`declaration` 给出原项目、版本和声明名；命令挂载还会标明别名、原路径 |
| 结构化命令 | `invocation`、`path`、`aliases`、直接子命令 `commands`；有签名时读 `mode`、`syntax`、`positional`、`options`、`exclusive`。脚本和独立制品不提供源码树，改用自身帮助 |
| 动作 | `schema`、`resultSchema`、`callbacks`、`slots`、`opaque`、`readOnly`、`uses`。没有声明的约束不猜测。按[笔记示例](../docs/projects.md#从查询结果替换回调)替换一步 |
| 试用输入 | `help` 与该节点的 [`examples`](../docs/projects.md#查公开入口)。查询只读声明，不加载业务模块或执行示例 |

## 内置能力

| 要做什么 | 如何使用 |
| --- | --- |
| 声明多级命令 | 在 `exports.cli` 写[签名和选项](cli/README.md)，无需引入 `cli` 项目 |
| 读取 YAML 或 JSON | 按[文件格式](../docs/request-syntax.md#文件格式)解析文本。清单和请求中的[引用与合并](../docs/request-syntax.md#引用与合并)由 DSL 插件展开 |
| 在清单中复用命令 | 文档内用 [`$/defs/…`](../docs/projects.md#复用声明)，跨项目用 [`别名#cli/命令` 挂载命令树](../docs/projects.md#组合已有命令)，`call: $count` 调用动作 |
| 在组合请求里读输入 | 用局部动作 [`$input`](../docs/plugins.md#项目入口) 读取命令参数或调用者传入的值 |
| 根据 TypeScript 声明生成帮助和校验规则 | 构建时读取动作的 [`declaration`](../docs/plugins.md#从声明生成帮助和校验规则) |
| 构建与发布 | [`pack` 交付插件包，`build` 构建独立命令，`publish` 生成 JR 发行清单](../docs/distribution.md) |
| 管理依赖和命令 | [`add` 接入目录或包，`use` 启用 JR 发行版](../docs/installation.md#安装项目)，`link` 另行部署全局短命令 |
| 在终端托管一批请求 | `global-jr batch` [提交和查询](../docs/hosting.md#根据回执继续)，`global-jr service` [管理服务](../docs/hosting.md#管理服务) |
| 在另一个项目里读取回执 | 引用完整发行版随附的[客户端项目](just-run/service/jr.yaml)，调用 [`request` 或 `query`](../docs/hosting.md#用动作提交和查询)。[离线试跑](../examples/README.md#两个项目共用一次提交) |
| 在常驻实例启用动作和规则 | [配置实例](../docs/instances.md)后用 `service manage preview-attach` 检查[项目入口](../docs/attachments.md#试跑余额提醒)，由管理员确认修订 |
| 订阅、上报事件或计算下次巡检时间 | 引用完整发行版的 [events](events/jr.yaml) 或 [time](time/jr.yaml) 项目，见[订阅和上报](../docs/attachments.md#订阅和上报)。仅需进程内回调时用 [Node 库](../packages/runtime/README.md#本地事件和计时) |

## 可选项目

下表列出可选项目的命令或动作，不代表当前环境已经安装。先[查当前项目](#选择查询范围)的实际挂载名和依赖别名，再按插件手册准备所需环境。

五个媒体项目可按需单独接入。下表列插件目录中的命令名；要在 JR 请求中串联动作，见[源码中的媒体组合请求](../examples/media/README.md)。

| 需求 | 项目与入口 | 使用说明 |
| --- | --- | --- |
| 在 YAML 组合请求中解析命令行参数 | [CLI](cli/jr.yaml) 的 `command` 动作 | [传入原始参数数组](cli/README.md#在组合请求中解析参数) |
| 查看 CPU、内存和 GPU，连续记录性能 | [System Monitor](system-monitor/jr.yaml) 的 `systemSnapshot`、`systemSeries`、`systemWatch`、`systemRecord` | [快照、短时取数、原单刷新与分块记录](system-monitor/README.md) |
| 比较图片、定位原件、查颜色或运动 | [Image Kit](image-kit/jr.yaml) · `image` | [拼版与回查](image-kit/README.md) · [画质、近重复与光流](image-kit/measurements.md) |
| 从实验表、向量或频谱绘图 | [Plot Kit](plot-kit/jr.yaml) · `plot` | [绘图](plot-kit/README.md) · [共轴比较与单位](plot-kit/README.md#多份数据共轴比较) |
| 初筛切镜、补取邻帧或截短片 | [Video Kit](video-kit/jr.yaml) · `video` | [按实际时点复看](video-kit/README.md) · [凭回执补帧](video-kit/README.md#凭回执补帧) |
| 测量电平、起音、频谱和声画时差 | [Audio Kit](audio-kit/jr.yaml) · `audio` | [分声道取样](audio-kit/README.md) · [单点与多点](audio-kit/README.md#jr-请求与对点) |
| 盲选图片、明选方案、收回批注 | [Pick Board](pick-board/jr.yaml) · `pick` | [本机评选](pick-board/README.md) · [新一轮盲选](pick-board/README.md#另开一轮盲选) · [批注与缺图](pick-board/README.md#图片批注与缺图) |
| 通过渠道生成图片或视频 | [Generate](generate/jr.yaml) 的 `generate` 命令和动作 | [从安装版试跑](generate/README.md#从安装版试跑) · [从源码构建](generate/README.md#从源码试跑) · [渠道实现](generate/README.md#渠道实现约定) · [托管生成](generate/README.md#托管生成) |

从[本机安装目录](../docs/installation.md#查阅本机文档)查已接入项目的说明和样例，例如 Generate 的模拟渠道 `offline.mjs`。源码项目可单独试用或[打包给其他项目](../docs/distribution.md#交付可组合的插件包)。绑定自己的动作见[插件开发](../docs/plugins.md)。
