# Just Run

用一份 [`jr.yaml`](docs/projects.md) 把已有函数变成命令，也可以把它们组合成批量任务。**命令**接收命令行参数，**动作**接收结构化输入并返回结果。两种入口可以共用同一个函数。

| 我想做什么 | 从哪里开始 |
| --- | --- |
| 使用已有工具 | [运行 JR](docs/installation.md#运行-jr) · [本机文档](docs/installation.md#查阅本机文档) · [查项目与插件](plugins/README.md) · [安装和更新](docs/installation.md#安装项目) |
| 用 JR 开发自己的工具 | [运行原理](docs/how-it-works.md) · [项目清单](docs/projects.md) · [请求语法](docs/request-syntax.md) |
| 修改 JR 本身 | [源码开发与验证](docs/development.md) · [决策与调查](docs/records.md) |

## 使用已有工具

在工作目录运行 `jr --help` 看当前项目的命令。没有项目时，`jr` 使用全局环境。随时可以用 `global-jr --help` 查全局命令。

- 想知道有哪些工具，先看[内置能力](plugins/README.md#内置能力)和[可选项目](plugins/README.md#可选项目)。查本机已启用的工具用 `global-jr plugin list`。
- 让助手调用或编写插件，用 `global-jr skill` 取得与当前版本配套的 [Skill](skills/just-run/SKILL.md)。

## 试用笔记工具

已安装 JR 时，用 [`global-jr check`](docs/installation.md#查阅本机文档) 找到本版 README，把同级的 `examples/` 复制到空工作目录。使用源码时，先[准备两个命令](docs/development.md#从本仓运行)，以仓库根为工作目录。然后进入[笔记项目](examples/command-tree/jr.yaml)：

```sh
cd examples/command-tree
jr notes title format --help
jr notes title format --help=cli
jr notes title format "Quick start" --upper
jr notes count "Quick start"
```

`format` 的[参数示例](plugins/cli/README.md#给命令写帮助和示例)有两种显示方式：`--help` 显示输入对象，`--help=cli` 显示下一行可直接运行的命令。最后两条分别输出 `QUICK START` 和 `11`。在[同一个模块](examples/command-tree/text.mjs)中，`format` 直接接收命令参数，`count` 还可由请求调用。

## 运行第一个动作

留在笔记目录，用全局命令查当前项目的动作，再预览[请求](examples/command-tree/count.yaml)。预览也会加载模块，请只对受信项目操作。

```sh
global-jr plugin list --project .
global-jr plugin info count --project .
global-jr preview count.yaml
```

确认目标是 `count`、输入为 `{text: "Quick start"}` 后，运行 `global-jr run count.yaml`，得到 `[{"id":"default","result":11}]`。要处理多条笔记，见[批量统计标题](examples/README.md#批量统计标题)；要在后台执行，见[托管与恢复](docs/hosting.md)。

## 接入自己的项目

- 已有 CLI：先[保留现有脚本](docs/projects.md#已有命令)，需要 JR 解析参数时再[声明子命令和选项](plugins/cli/README.md)。
- 已有函数：把函数[导出为动作](docs/plugins.md)，再用 [YAML 请求](docs/request-syntax.md#单次调用)组合调用。
- 已有 JR 项目：可以[挂载其他项目的命令](docs/projects.md#组合已有命令)，或把自己的工具[构建并发布](docs/distribution.md)。
