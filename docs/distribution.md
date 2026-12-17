# 构建和发布工具

在作者目录运行 `jr build`，把 [`jr.yaml` 的公开入口](projects.md#项目清单)打包成制品。要交付固定版本，再用 `jr publish` 生成发行清单。只想在本机使用自己的命令，可以[直接安装作者目录](installation.md#从作者目录安装)。

## 构建与发布

使用默认构建插件时，准备 Bun，在清单中填写 `name`、精确的 `version` 和 `description`。在受信的项目目录依次执行以下步骤：

1. `jr build [输出目录]` 默认写入 `dist/`。核对入口产物和 `build.json`。
2. `jr publish [制品目录] [发行目录]` 默认从 `dist/` 发布到 `feed/`。插件核对清单、`build.json` 和制品摘要，按版本保存文件，更新发行清单 `feed/jr.yaml`，其中列出公开入口、制品地址和 SHA-256。同一发行目录保留各版制品，版本号不可复用。
3. 使用方可以[安装发行清单](installation.md#指定发行清单)。要支持按名称安装，按[目录源或 HTTPS 索引](installation.md#默认目录与自定义源)的布局提供发行版。完整操作见[在本机发布两个版本](../examples/project-versions.md)。

发布前，把制品仍需使用的项目依赖指向可安装的发行清单。安装时 `jr` 读取清单和制品，不执行目标项目的安装脚本。

作者可用 `commands.build` 和 `commands.publish` 指定自己的[组合请求](plugins.md#项目入口)，替换对应的[默认构建插件](../plugins/build/index.ts)。输出位置和制品格式由自定义请求决定。

## 把固定组合打包成独立入口

`exports.cli` 和 `exports.actions` 也可指向 YAML 请求。独立打包使用不带调度的单个 `run`，调用本地 JS/TS 函数或直接依赖项目在 `exports.actions` 公开的模块函数。构建按当前项目选版，把实际调用的函数编入制品，用过的依赖别名记在 `build.json` 的 `embedded` 中，发行时省去对应运行依赖。其他项目依赖仍须指向发行清单。

命令的终端输出和退出码由[命令入口声明](projects.md#yaml-命令的终端输出)决定。

用 `slots` 声明嵌套调用，函数通过 `ctx.get` 和 `ctx.call` 按需取值。若需要批量、调度、回调声明、内部函数的 Schema 校验或原生适配，改用[项目内的动态组合](plugins.md#项目入口)。

[独立打包示例](../workflows/build-composition.ts)展示如何让命令和动作各自只携带用到的模块。
