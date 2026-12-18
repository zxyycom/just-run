# Just Run

**写一次 JS/TS 函数，在终端直接用，在别的项目里接着用。**

用一份 [`jr.yaml`](docs/projects.md) 把函数公开为**动作**，其他项目就能在 YAML 请求中传入结构化数据、组合调用。给动作配一条**命令**，还可以在终端查帮助、试参数。

Just Run（JR）让你把稳定的逻辑留在函数里，把各项目不同的选择写进 YAML。例如，[编辑工具可以复用笔记工具的计数动作](#在另一个项目里复用)，两个项目也可以共用一套流程，各自[选择存储方式](examples/plugin-callbacks.md#换一个存储动作)。

| 我想做什么 | 从哪里开始 |
| --- | --- |
| 使用已有工具 | [运行 JR](docs/installation.md#运行-jr) · [本机文档](docs/installation.md#查阅本机文档) · [查项目与插件](plugins/README.md) · [安装和更新](docs/installation.md#安装项目) |
| 用 JR 开发自己的工具 | [从源码联调到插件包](examples/README.md#从源码联调到插件包) · [如何设计可复用的动作](docs/plugins.md#把哪些选择留给使用方) · [运行原理](docs/how-it-works.md) · [项目清单](docs/projects.md) · [请求语法](docs/request-syntax.md) |
| 修改 JR 本身 | [源码开发与验证](docs/development.md) · [决策与调查](docs/records.md) |

## 使用已有工具

先用 `global-jr check` 核对运行入口和本版 README。在工作目录运行 `jr --help` 看最近项目的命令。没有项目时，`jr` 使用全局环境。随时可以用 `global-jr --help` 查全局命令。

- 想知道有哪些工具，先看[内置能力](plugins/README.md#内置能力)和[可选项目](plugins/README.md#可选项目)。查本机已启用的工具用 `global-jr plugin list`。
- 要给当前项目加工具，在项目根用 [`global-jr add ../tool --project .` 联调受信目录，或用 `global-jr add ../tool.tgz --project .` 接入插件包](docs/installation.md#直接使用源码和包)。用 `global-jr project list --project .` 查别名和版本。拿到的是 JR 发行清单时，改用 [`install` 预取或 `use` 启用](docs/installation.md#安装项目)。省略 `--project .` 会指向全局环境。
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

## 在另一个项目里复用

要给编辑工具加一条检查标题长度的命令，在[笔记项目](examples/command-tree/jr.yaml)旁新建 `examples/editor/jr.yaml`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  cli:
    title-length <text>: $book.count
```

进入 `editor/`，运行 `jr title-length "Quick start"` 得到 `11`。在这个项目的 YAML 请求中也可以直接写 `run: {$book.count: {text: "Quick start"}}`。

编辑工具决定命令叫什么，笔记项目负责怎么计数。只要 `count` 的名字和输入输出约定不变，作者移动函数文件时，编辑工具的清单和请求都能原样使用。

## 接入自己的项目

- 已有 CLI：先[保留现有脚本](docs/projects.md#已有命令)，需要 JR 解析参数时再[声明子命令和选项](plugins/cli/README.md)。
- 已有函数：把函数[导出为动作](docs/plugins.md)，再用 [YAML 请求](docs/request-syntax.md#单次调用)组合调用。
- 已有 JR 项目：可以[挂载其他项目的命令](docs/projects.md#组合已有命令)。要让别人也能挂载，用 [`pack` 交付插件包](docs/distribution.md#交付可组合的插件包)；只给用户一条独立命令，用 [`build`](docs/distribution.md#分发命令树)。
