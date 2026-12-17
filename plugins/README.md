# 浏览插件与项目

要查本机有哪些工具，先用 `jr --help` 看当前命令、`global-jr --help` 看全局命令。只有单文件时，先[准备两个入口](../docs/installation.md#运行-jr)。要了解 JR 提供什么，见[内置能力](#内置能力)和[可选项目](#可选项目)。

- 要读本地清单，包括私有绑定和作者命令，用 [`global-jr project inspect [file]`](../docs/projects.md#读取展开后的清单)。
- 要查可调用的公开入口，用 `plugin list` 找名称，`plugin info` 看用法和约束。
- 要查发行项目及其公开入口摘要，用 `project list` 和 `project info`。

## 选择查询范围

| 要查什么 | 列表 | 详情 |
| --- | --- | --- |
| 当前项目的公开入口 | `global-jr plugin list --project .` | `global-jr plugin info <入口名> --project .` |
| 全局依赖提供的命令 | `global-jr plugin list` | `global-jr plugin info <命令名>` |
| 全局已启用的发行项目 | `global-jr project list` | `global-jr project info <项目名>` |
| 指定源里能取得的入口 | `global-jr plugin list --source local` | `global-jr plugin info <入口名> --source local` |
| 指定源里能取得的项目 | `global-jr project list --source local` | `global-jr project info <项目名> --source local` |

**项目范围**：项目提供 `plugin` 管理命令时，`jr plugin list` 默认查最近项目。`--project .` 要求当前目录有 `jr.yaml`，在子目录用 `--project <项目根目录>`。查已下载的另一版依赖时，可加 [`--version 别名@版本`](../docs/installation.md#安装与选版)。

在[笔记项目](../examples/command-tree/jr.yaml)中，用 `global-jr plugin info count --project .` 查动作的输入约束，用 `jr notes count --help` 查命令参数。要看 `format` 的对象示例，用 `jr notes title format --help`；要复制命令，改用 [`--help=cli`](cli/README.md#给命令写帮助和示例)。

**全局范围**：默认全局环境的 `plugin list` 列出依赖提供的命令。若 `JR_HOME/jr.yaml` 自定义了命令，则按该清单的公开入口查询。例如，[全局启用](../docs/installation.md#从作者目录安装)笔记项目后，用 `global-jr project info notebook` 查项目，用 `global-jr plugin info notes` 查命令。

全局子命令优先。工具与管理命令重名时，用 [`global-jr project run <依赖别名> <命令名> …`](../docs/installation.md#调用全局工具) 指定工具。

**指定源**：`plugin list` 和 `plugin info` 的 `--source` 只查一个[已配置的源](../docs/installation.md#默认目录与自定义源)，与 `--project`、`--version` 分别互斥。HTTPS 源会读取索引和发行清单。查询不安装制品或加载目标模块，外置 Schema 保留引用。选定工具后，按项目名和源名[启用](../docs/installation.md#按名称安装)。要在本地请求中调用动作，需在[使用方项目中声明依赖](../docs/installation.md#在本地项目中按名称声明依赖)。

### 读取查询结果

`plugin list` 返回入口摘要数组。按 `kind`（`cli` 或 `action`）、`name`、`project` 和 `version` 定位入口，`description` 说明用途。查源时还有 `source`。`project info` 的 `entries` 也是入口摘要。查全局启用的版本时，`directory` 指向本机安装目录，从这里[打开项目 README](../docs/installation.md#查阅本机文档)。

`plugin info` 只匹配一项时返回对象；命令和动作同名或多个项目命中时返回数组。详情按声明提供 `help`、[`example`](../docs/projects.md#查公开入口) 和动作的 `schema`、`resultSchema`、`callbacks`、`slots`、`readOnly`、`uses`。

## 内置能力

| 要做什么 | 如何使用 |
| --- | --- |
| 声明多级命令 | 在 `exports.cli` 写[签名和选项](cli/README.md)，无需引入 `cli` 项目 |
| 读取 YAML 或 JSON | 按[文件格式](../docs/request-syntax.md#文件格式)解析文本。清单和请求中的[引用与合并](../docs/request-syntax.md#引用与合并)由 DSL 插件展开 |
| 在清单中复用命令 | 文档内用 [`$/defs/…`](../docs/projects.md#复用声明)，跨项目用 [`别名#cli/命令` 挂载命令树](../docs/projects.md#组合已有命令)，`call: $count` 调用动作 |
| 在组合请求里读输入 | 用局部动作 [`$input`](../docs/plugins.md#项目入口) 读取命令参数或调用者传入的值 |
| 根据 TypeScript 声明生成帮助和校验规则 | 构建时读取动作的 [`declaration`](../docs/plugins.md#从声明生成帮助和校验规则) |
| 构建与发布 | [`global-jr build` 和 `global-jr publish`](../docs/distribution.md) 默认调用构建插件 |
| 管理依赖和命令 | 用 [`global-jr install`、`global-jr use`、`global-jr update`、`global-jr link`](../docs/installation.md#安装项目) 管理项目和本机命令 |

## 可选项目

Generate 将模拟渠道 `offline.mjs` 和说明一起交付；已启用时，可直接从[本机安装目录](../docs/installation.md#查阅本机文档)取用。

| 需求 | 项目与入口 | 使用说明 |
| --- | --- | --- |
| 在 YAML 组合请求中解析命令行参数 | [CLI](cli/jr.yaml) 的 `command` 动作 | [传入原始参数数组](cli/README.md#在组合请求中解析参数) |
| 通过渠道生成图片或视频 | [Generate](generate/jr.yaml) 的 `generate` 命令和动作 | [从安装版试跑](generate/README.md#从安装版试跑) · [从源码构建](generate/README.md#从源码试跑) · [渠道实现](generate/README.md#渠道实现约定) · [托管生成](generate/README.md#托管生成) |

要绑定自己的动作，见[插件开发](../docs/plugins.md)。
