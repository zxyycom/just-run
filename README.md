# Just Run

用一份 [`jr.yaml`](docs/projects.md) 把已有函数变成终端命令，也可以把它们组合成批量任务。**命令**接收命令行参数，**动作**接收结构化输入并返回结果。两种入口可以共用同一个函数。

[安装与更新](docs/installation.md) · [查找项目与插件](plugins/README.md) · [运行原理](docs/how-it-works.md) · [项目清单](docs/projects.md) · [请求语法](docs/request-syntax.md)

[调用和编写插件](skills/just-run/SKILL.md) · [检查运行环境](docs/installation.md#检查运行环境) · [开发与验证](docs/development.md)

已有 JR 时，运行 `global-jr skill` 即可取得当前版本的插件用法和最小示例，直接交给 AI 助手。只有[独立文件](docs/distribution.md#获取随版-skill)时，在没有项目的目录运行 `node ./just-run.min.mjs skill`。

## 试用笔记工具

准备 Node.js 24.18+ 和 pnpm，[获取含子模块的源码](docs/development.md#从本仓运行)后，在仓库根目录运行：

```sh
pnpm install --frozen-lockfile
cd examples/command-tree
node ../../src/cli.ts notes --help
node ../../src/cli.ts notes title format "Quick start" --upper
node ../../src/cli.ts notes count "Quick start"
```

后两条分别输出 `QUICK START` 和 `11`。对照[示例清单](examples/command-tree/jr.yaml)和[函数实现](examples/command-tree/text.mjs)：`format` 直接指定函数，`count` 则通过 `$count` 调用带输入和结果校验的动作。

## 运行第一个动作

[准备好两个命令](docs/development.md#从本仓运行)后，回到 `examples/command-tree` 目录。`jr` 使用最近的 `jr.yaml`，目录树中找不到项目时使用全局环境。`global-jr` 直接调用全局工具。这里用它查看当前项目的动作，预览并运行[同一份请求](examples/command-tree/count.yaml)：

```sh
global-jr plugin list --project .
global-jr plugin info count --project .
global-jr preview count.yaml
global-jr run count.yaml
```

列表里有命令 `notes` 和动作 `count`。预览会加载项目模块，请只对受信项目操作。检查预览里的动作名、输入及来源，再运行请求。运行结果是 `[{"id":"default","result":11}]`。要一次处理多条笔记，见[批量统计标题](examples/README.md#批量统计标题)。

## 接入自己的项目

| 目标 | 从这里开始 |
| --- | --- |
| 把现有工具接入 JR | [保留已有脚本](docs/projects.md#已有命令) · [用 CLI 插件声明参数、子命令和帮助](plugins/cli/README.md) |
| 组合命令和动作 | [引用项目与挂载命令](docs/projects.md#组合已有命令) · [动作与 Schema](docs/plugins.md) · [编写请求](docs/request-syntax.md) |
| 查找、安装和分发工具 | [内置能力](plugins/README.md#内置能力) · [可选项目](plugins/README.md#可选项目) · [选版与命令链接](docs/installation.md#安装项目) · [独立构建与发布](docs/distribution.md) |
| 批量运行和恢复 | [运行示例](examples/README.md) · [调度规则](docs/request-syntax.md#调度) · [托管与恢复](docs/hosting.md) |

## 了解 JR 自身

[根清单](jr.yaml)公开 `jr` 和 `global-jr` 两个命令。它们共用同一棵命令树，只是启动参数不同，因此[只构建一个 `just-run.min.mjs`](docs/distribution.md#独立构建-just-run)。直接运行源码或这个文件都默认使用 `jr`；要[选择全局入口](docs/installation.md#运行-jr)，在调用时设 `JR_INVOKED_AS=global-jr`。要修改 JR，见[开发与验证](docs/development.md)及[决策与调查](docs/records.md)。
