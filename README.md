# Just Run

用一份 [`jr.yaml`](docs/projects.md) 把函数交给终端和其他工具。**命令**接收命令行参数，**动作**接收结构化数据、返回结果。两种入口可以调用同一个函数。

[安装 jr](docs/installation.md#运行-jr) · [查找工具](plugins/README.md) · [示例](examples/README.md) · [构建与发布](docs/distribution.md)

Just Run 自己也是一个项目。打开[仓库根清单](jr.yaml)看包管理、构建、本地执行和调度四个项目怎样组合成 `jr`。在仓库根运行 [`global-jr project inspect`](docs/projects.md#读取展开后的清单)，可读取本地声明的 JSON；跨项目挂载仍保留引用。

## 试用笔记工具

准备好 [`jr`](docs/installation.md#运行-jr) 后，从本仓根目录进入[示例项目](examples/command-tree/jr.yaml)。`jr` 使用最近的 `jr.yaml`，没有项目时使用全局环境。`global-jr` 始终调用全局工具；下例由它查看项目入口，再由 `jr` 运行示例自己的命令。

```sh
cd examples/command-tree
global-jr plugin list --project .
jr notes --help
jr notes title --help
jr notes title format --help
jr notes title format "Quick start" --upper
jr notes count "Quick start"
```

列表里有命令 `notes` 和动作 `count`。沿帮助找到 `format` 后，倒数第二条命令输出 `QUICK START`。最后一条把 `{text: "Quick start"}` 交给动作 `count`，输出 `11`。对照[函数实现](examples/command-tree/text.mjs)看两条路径的区别。

## 运行第一个动作

在同一目录下把以下内容保存为 `count.yaml`，直接调用动作。预览会加载模块，请只使用受信项目。

```yaml
run: {$count: {text: "Quick start"}}
```

```sh
global-jr plugin info count --project .
global-jr preview count.yaml
global-jr run count.yaml
```

详情列出输入和结果的 Schema，预览显示动作名、输入及来源。运行返回 `[{"id":"default","result":11}]`。要一次处理多条笔记，见[批量示例](examples/README.md#批量统计标题)。

## 接入自己的项目

| 目标 | 从这里开始 |
| --- | --- |
| 定义命令、子命令和参数 | [CLI 签名与帮助](plugins/cli/README.md) · [保留已有脚本](docs/projects.md#已有命令) |
| 复用函数和声明 | [项目清单](docs/projects.md) · [动作与 Schema](docs/plugins.md) · [请求语法](docs/request-syntax.md) |
| 把工具给其他项目使用 | [引用本地项目](docs/projects.md#本地项目) · [挂载命令树](docs/projects.md#组合已有命令) · [交付独立入口](docs/distribution.md) · [安装、选版与 PATH](docs/installation.md) |
| 批量运行和恢复 | [本地批量示例](examples/README.md#批量统计标题) · [一次调用如何执行](docs/how-it-works.md) · [调度](docs/request-syntax.md#调度) · [托管与恢复](docs/hosting.md) |

给 AI 助手使用时，可按客户端方式加载随仓可选的 [Just Run skill](skills/just-run/SKILL.md)，引导它先查现有入口和契约。运行 `jr` 本身不需要 skill。

[开发与验证](docs/development.md) · [决策与调查](docs/records.md)
