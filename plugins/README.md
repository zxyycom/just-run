# 浏览插件与项目

用 `jr --help` 看当前命令、`global-jr --help` 看全局管理命令，查全局依赖提供的命令用 `global-jr plugin list`。只有单文件时，先[准备两个入口](../docs/installation.md#运行-jr)。要了解 JR 提供什么，见[内置能力](#内置能力)和[可选项目](#可选项目)。

- 要读本地清单，包括私有绑定和作者命令，用 [`global-jr project inspect [file]`](../docs/projects.md#读取展开后的清单)。
- 要查可调用的公开入口，用 `plugin list` 找名称，`plugin info` 看用法和约束。
- 要查项目来源、版本和公开入口摘要，用 `project list` 和 `project info`。

## 选择查询范围

| 要查什么 | 列表 | 详情 |
| --- | --- | --- |
| 当前项目的公开入口 | `global-jr plugin list --project .` | `global-jr plugin info <入口名> --project .` |
| 全局依赖提供的命令 | `global-jr plugin list` | `global-jr plugin info <命令名>` |
| 当前项目的直接依赖 | `global-jr project list --project .` | `global-jr project info <别名> --project .` |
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

`project info` 的 `entries` 是提供方的公开入口。查已接入的项目时，`alias` 对应使用方清单里的别名，`directory` 指向[本机资料](../docs/installation.md#查阅本机文档)所在的实际目录。路径引用的 `source` 是清单路径；JR 发行依赖显示源名或清单地址；包依赖显示 `pnpm:包名`，另有实际的 `packageVersion`，不一定等于 JR 清单的 `version`。

例如在[联调示例](../examples/README.md#从源码联调到插件包)的 `app/` 查 `global-jr project info lib --project .` 能看到 `stamp`、`echo` 和 `route`。但 `global-jr plugin list --project .` 只列使用方公开的 `review`。查挂载后的参数用 `jr review check echo --help`；查提供方动作的契约用 `global-jr plugin info route --project <directory>`，把 `<directory>` 换成刚查到的路径。

`plugin info` 只匹配一项时返回对象；命令和动作同名或多个项目命中时返回数组。详情按声明提供 `help`、[`example`](../docs/projects.md#查公开入口) 和动作的 `schema`、`resultSchema`、`callbacks`、`slots`、`readOnly`、`uses`。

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
| 按时间或状态发起下一批 | 用 `project inspect` 查 `exports.triggers`，由部署方[授权常驻服务执行](../docs/hosting.md#自动触发) |

## 可选项目

Generate 将模拟渠道 `offline.mjs` 和说明一起交付；已启用时，可直接从[本机安装目录](../docs/installation.md#查阅本机文档)取用。

| 需求 | 项目与入口 | 使用说明 |
| --- | --- | --- |
| 在 YAML 组合请求中解析命令行参数 | [CLI](cli/jr.yaml) 的 `command` 动作 | [传入原始参数数组](cli/README.md#在组合请求中解析参数) |
| 通过渠道生成图片或视频 | [Generate](generate/jr.yaml) 的 `generate` 命令和动作 | [从安装版试跑](generate/README.md#从安装版试跑) · [从源码构建](generate/README.md#从源码试跑) · [渠道实现](generate/README.md#渠道实现约定) · [托管生成](generate/README.md#托管生成) |

要绑定自己的动作，见[插件开发](../docs/plugins.md)。
