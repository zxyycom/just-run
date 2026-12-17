# 浏览插件与项目

从要执行任务的目录开始。`jr --help` 查看当前环境，`global-jr --help` 查看全局环境。要让 AI 助手沿同一路径查找，可加载[可选 skill](../skills/just-run/SKILL.md)。

以下示例使用[发行版的全局命令树](../docs/installation.md#运行-jr)。只想读一份本地清单时，用 [`global-jr project inspect [file]`](../docs/projects.md#读取展开后的清单)。它输出展开后的声明，包含项目私有的绑定和作者命令。要查公开给调用方的名称和契约，按下表选范围。

## 选择查询范围

| 要查什么 | 列表 | 详情 |
| --- | --- | --- |
| 当前项目的公开入口 | `global-jr plugin list --project .` | `global-jr plugin info <入口名> --project .` |
| 全局依赖提供的命令 | `global-jr plugin list` | `global-jr plugin info <命令名>` |
| 全局已启用的发行项目 | `global-jr project list` | `global-jr project info <项目名>` |
| 指定源里能取得的入口 | `global-jr plugin list --source local` | `global-jr plugin info <入口名> --source local` |
| 指定源里能取得的项目 | `global-jr project list --source local` | `global-jr project info <项目名> --source local` |

在[笔记示例](../examples/command-tree/jr.yaml)目录试 `global-jr plugin info count --project .` 看动作约束，`jr notes --help` 看子命令。项目名是 `notebook`。只有[全局启用](../docs/installation.md#安装项目)后，才可用 `global-jr project info notebook` 查登记信息。仅进入源码目录或安装使用方依赖不会把项目加入本机列表。

- **项目范围**：`--project .` 要求当前目录有 `jr.yaml`，在子目录用 `--project <项目根目录>`。默认全局环境只列依赖提供的命令。若 `JR_HOME/jr.yaml` 自定义了命令树，以该清单的公开入口为准。
- **指定源**：`--source` 仅查一个[已配置的源](../docs/installation.md#默认目录与自定义源)，不与本机结果合并，也不与 `--version` 并用。HTTPS 源会读取索引和发行清单；查询不安装制品、不加载目标模块。查到入口后按所属项目名[启用](../docs/installation.md#安装项目)。
- **读取 JSON**：项目详情中的 `entries` 是入口摘要。插件列表按 `kind`（`cli` 或 `action`）、`name`、`project`、`version` 和 `description` 展示，选源时带 `source`。`plugin info` 单个匹配返回对象，同名命令与动作或源内多个项目命中时返回数组。详情按声明提供 `help`、[`example`](../docs/projects.md#查公开入口) 和动作的 `schema`、`resultSchema`、`callbacks`、`slots`、`readOnly`、`uses`。源清单中的外置 Schema 只显示引用。

`global-jr batch list` 查询的是[托管批次](../docs/hosting.md#根据回执继续)。

## 内置能力

| 要做什么 | 如何使用 |
| --- | --- |
| 声明多级命令 | 在 `exports.cli` 写[签名和选项](cli/README.md)，无需引入 `cli` 项目 |
| 读取 YAML 或 JSON | 按[文件格式](../docs/request-syntax.md#文件格式)解析文本。清单和请求中的[引用与合并](../docs/request-syntax.md#引用与合并)由 [DSL 插件](dsl/expansion.ts)展开 |
| 在清单中复用命令 | 文档内用 [`$/defs/…`](../docs/projects.md#复用声明)，跨项目用 [`别名#cli/命令` 挂载命令树](../docs/projects.md#组合已有命令)，`call: $count` 调用动作 |
| 在组合请求里读输入 | 用局部动作 [`$input`](../docs/plugins.md#项目入口) 读取命令参数或调用者传入的值 |
| 根据 TypeScript 声明生成帮助和校验规则 | 构建时读取动作的 [`declaration`](../docs/plugins.md#从声明生成帮助和校验规则) |
| 构建与发布 | [`global-jr build` 和 `global-jr publish`](../docs/distribution.md) 默认调用构建插件 |
| 管理依赖和命令 | 用 [`global-jr install`、`global-jr use`、`global-jr update`、`global-jr link`](../docs/installation.md#安装项目) 管理项目和本机命令 |

## 可选项目

| 需求 | 项目与入口 | 使用说明 |
| --- | --- | --- |
| 在 YAML 组合请求中解析命令行参数 | [CLI](cli/jr.yaml) 的 `command` 动作 | [传入原始参数数组](cli/README.md#在组合请求中解析参数) |
| 通过渠道生成图片或视频 | [Generate](generate/jr.yaml) 的 `generate` 命令和动作 | [离线试跑与安装](generate/README.md#从源码试跑) · [渠道实现](generate/README.md#渠道实现约定) · [托管生成](generate/README.md#托管生成) |

要绑定自己的动作，见[插件开发](../docs/plugins.md)。
