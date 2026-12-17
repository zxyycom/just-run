# 安装和使用项目

已有 `jr` 时，先按使用范围选命令。下表以 `stamp` 为项目名、`marker` 为使用方别名：

| 使用范围 | 首装或按锁补件 | 更新 | 调用 |
| --- | --- | --- | --- |
| [当前项目](#在本地项目中按名称声明依赖)的命令和动作 | 在使用方目录执行 `jr install` | `jr update marker` | `jr marker.stamp hello`、`$marker.mark` |
| [本机](#按名称安装)各目录的命令 | `jr install stamp` | `jr update --global stamp` | `jr stamp hello` |

两份锁独立选版。已有发行清单地址或只想临时试用某版，见[安装与选版](#安装与选版)。从零试跑可按下文在同一个临时目录构建 `jr`、发布 `stamp`，再分别更新。

## 构建并安装 jr

按[从本仓运行](../README.md#从本仓运行)准备 Node.js、依赖和子模块，确保能调用 Bun。在仓库根目录新开一个 PowerShell 7.4+ 会话，按顺序执行。示例把缓存、本机登记和命令链接都放进临时目录，`PATH` 只在当前会话生效。

```powershell
$lab = [IO.Directory]::CreateTempSubdirectory('jr-').FullName
$env:JR_HOME = Join-Path $lab home
node src/cli.ts build "$lab/out-1"
node "$lab/out-1/just-run.min.mjs" build "$lab/out-2"
node "$lab/out-2/just-run.min.mjs" publish "$lab/out-2" "$lab/jr-feed"
node "$lab/out-2/just-run.min.mjs" install "$lab/jr-feed/jr.yaml" --link
$env:PATH = (Join-Path $env:JR_HOME bin) + [IO.Path]::PathSeparator + $env:PATH
Set-Location $lab
jr --help
```

两轮都执行[根清单](../jr.yaml)的[构建请求](../requests/build.yaml)。在源码目录外看到 Just Run 帮助即完成 `jr` 安装。[Generate 命令](../plugins/generate/README.md)由独立项目发布。只验证两轮构建可在仓库根运行 [`node workflows/build.ts`](../workflows/build.ts)。

## 本地项目

在[上一步](#构建并安装-jr)的临时目录 `$lab` 下新建相邻的 `author` 和 `app` 目录。作者提供以下三个文件。

`author/jr.yaml` 让两个入口共用项目版本。若声明 `runtime`，运行项目的 Just Run 版本须精确匹配。

```yaml
name: stamp
version: 1.0.0
runtime: 0.1.0
description: 给输入标记实现版本
exports:
  actions:
    mark: ./mark.mjs
  cli:
    stamp: ./main.mjs
```

`author/mark.mjs` 只收发业务数据：

```js
export default value => ({v: 1, value});
```

`author/main.mjs` 处理命令行输入和输出：

```js
import mark from "./mark.mjs";
console.log(JSON.stringify(mark(process.argv[2])));
```

在 `app/jr.yaml` 写 `plugins: {marker: ../author/jr.yaml}`，在 `app/request.yaml` 写 `run: {$marker.mark: hello}`。清单里的路径相对声明文件。先直接引用本地项目：

```powershell
Set-Location "$lab/app"
jr preview request.yaml
jr run request.yaml
jr marker.stamp hello
jr run --version marker@1.0.0 request.yaml
```

预览显示 `marker.mark` 和 `hello`。动作的 `result` 与命令打印的内容都是 `{"v":1,"value":"hello"}`。`marker` 是使用方起的别名，换成 `left` 就用 `$left.mark` 和 `jr left.stamp`。

## 查公开入口

在[本地项目](#本地项目)的 `app/` 目录运行：

```powershell
jr plugin list
jr plugin info marker.mark
```

`plugin list` 按 `kind` 区分动作和命令，默认还列出本机公开命令。[显式选版](#安装与选版)只查当前项目。`plugin info` 显示项目、版本、用途和示例。自动补的 `hello` 只演示调用形式，输入要求看作者提供的 `help`、`schema` 与 `callbacks`。

安装后可离线查询，不加载目标模块。`jr list` 则连接服务[查托管批次](hosting.md#根据回执继续)。

## 构建与发布

发布需要 `name`、精确的 `version` 和 `description`。在 `author/` 用 Bun 按入口打包，核对独立命令的输出，再发布到[默认目录源](#默认目录与自定义源)：

```powershell
Set-Location "$lab/author"
jr build
node dist/stamp.mjs hello
$feed = Join-Path $env:JR_HOME sources/local/stamp
jr publish dist $feed
```

`build` 默认写入 `dist/`。`publish` 核对清单、`build.json` 和制品摘要，将文件放进 `$feed/1.0.0/`，更新发行清单 `$feed/jr.yaml`（公开入口、制品地址和 SHA-256）。同一发行目录保留各版制品，版本号不可复用。省略两个参数时默认发布到作者目录下的 `feed/`。

作者可用 `commands.build` 和 `commands.publish` 指定自定义请求，省略时使用[随附构建插件](../plugins/build/index.ts)。要发布带项目依赖的工具，先让这些依赖指向可安装的发行描述。安装时 `jr` 只读取目标清单和制品，不执行目标项目的安装脚本。开发依赖和输入约定见[项目入口](plugins.md#项目入口)。

### 把固定组合打包成独立入口

`exports.cli` 和 `exports.actions` 也可指向 YAML 请求。要打包成独立制品，使用不带调度的单个 `run`，只调用本项目内的 JS/TS 函数。用 `slots` 声明嵌套调用，函数通过 `ctx.get` 和 `ctx.call` 按需取值。若需要批量、调度、回调声明、内部函数的 Schema 校验或原生适配，改用[项目内的动态组合](plugins.md#项目入口)。

在仓库根运行 [`node workflows/build-composition.ts`](../workflows/build-composition.ts)。示例命令 `sum` 从 `$input` 读到 `["7","2"]`，转换为数字交给 `add`。移出作者目录后，`node sum.mjs 7 2` 仍输出 `9`。同例的 `total.mjs` 直接接收对象。核对 `build.json` 中各自的 `inputs`，每个入口只带自己的 YAML、`compute.mjs` 和 `math.mjs`。

## 按名称安装

`jr install <名称> [--source <源名>] [--link]` 按发行清单的 `name` 登记到 `JR_HOME/jr.lock`。接着[发布示例](#构建与发布)，在项目外运行：

```powershell
Set-Location $lab
jr install stamp
jr stamp hello
```

输出应为 `{"v":1,"value":"hello"}`。只查指定源并同时创建命令链接时，用 `jr install stamp --source local --link`。同一份本机登记中，同名项目只能来自一个来源。

### 默认目录与自定义源

`JR_HOME` 默认为用户主目录下的 `.jr`。没有 `JR_HOME/sources.yaml` 时，依次查两个本机目录：`local`（`sources/local`）、`official`（`sources/official`）。按名称安装需要 `<源目录>/<项目名>/jr.yaml` 中的 `artifacts` 和对应制品。

用 `JR_HOME/sources.yaml` 替换整个默认列表。源名唯一，`path` 相对配置文件解析，`url` 指向受信的 HTTPS 静态索引，二选一。以下网址为占位示例：

```yaml
sources:
  - {name: local, path: sources/local}
  - {name: mirror, url: https://example.invalid/catalog/index.yaml}
```

HTTPS 索引按项目名提供相对发行清单路径：

```yaml
plugins:
  stamp: releases/stable/jr.yaml
```

`jr` 请求固定索引，在本地查表。上例命中后读取该站的 `/catalog/releases/stable/jr.yaml`，再按清单取件。

首次安装只在当前源未收录项目时继续查找，首个命中决定来源。清单无效、项目名或摘要不符都会停止。指定源时只查该源。更新沿用锁定的源名，调整顺序不影响已选来源。

### 在本地项目中按名称声明依赖

将[本地项目](#本地项目)的 `app/jr.yaml` 改成：

```yaml
plugins:
  marker: {project: stamp, source: local}
```

```powershell
Set-Location "$lab/app"
jr install
jr plugin info marker.mark
jr run request.yaml
```

核对版本为 `1.0.0`，动作返回第一版。`source` 可省略，首次安装时按源顺序选择。目录源在项目锁中记录源名与源内相对路径。换机时配置同名源，备齐锁定制品后执行 `jr install`。

`{project, source}` 用于本地使用方的 `plugins`。发行清单的依赖写发行清单地址。选源与换机示例见 [`node workflows/sources.ts`](../workflows/sources.ts)。

## 安装与选版

本机登记写入 `JR_HOME/jr.lock`，项目依赖写入使用方 `jr.yaml` 同级的 `jr.lock`。锁记录来源、精确版本、平台、导出、依赖和制品摘要。优先选当前平台（如 `win32-x64`），缺少时选发行方提供的 `default`。

**直接指定发行清单**：已有清单时，可改用 `jr install ./feed/jr.yaml` 登记本机，或在使用方 `plugins` 中写 `marker: ../feed/jr.yaml` 后执行 `jr install`。两种写法都可用 HTTPS 清单地址，均跳过选源。`--source` 仅用于按名称安装。直接引用[本地源码](#本地项目)时，`jr install` 跳过该依赖。

**更新本机版本**：接着[项目安装示例](#在本地项目中按名称声明依赖)，把 `author/jr.yaml` 的 `version` 改为 `2.0.0`，把 `mark.mjs` 中的 `v: 1` 改为 `v: 2`。发布后只更新本机登记：

```powershell
Set-Location "$lab/author"
jr build
jr publish dist $feed
Set-Location "$lab/app"
jr update --global stamp
jr stamp hello
jr run request.yaml
```

`jr stamp hello` 输出第二版。`jr run request.yaml` 仍按项目锁返回第一版。项目未锁定该依赖时，可使用来源匹配的本机版本。

**临时选版**：`--version` 按项目依赖别名选用已取得的版本，优先于项目锁。只查当前项目，只影响本次调用；子项目的依赖按自己的锁选择。

```powershell
jr plugin list --version marker@2.0.0
jr plugin info marker.mark --version marker@2.0.0
jr preview --version marker@2.0.0 request.yaml
jr run --version marker@2.0.0 request.yaml
jr --version marker@2.0.0 marker.stamp hello
```

**更新项目锁**：在 `app/` 运行 `jr update marker`。再用 `jr run request.yaml` 和 `jr marker.stamp hello` 核对动作与命令均返回第二版。托管服务另由管理员[激活项目动作](hosting.md#激活项目动作)。

更新失败保留原锁。锁定制品缺失时，核对来源和平台，用持有对应锁的项目执行 `jr install` 补件。独立更新与失败恢复见 [`node workflows/install.ts`](../workflows/install.ts)。

**管理本机命令**：`jr link stamp` 创建命令链接，`jr unlink stamp` 移除链接。直接运行 `stamp hello` 需将 `JR_HOME` 下的 `bin/` 加入 `PATH`。关闭示例会话可恢复原环境，临时目录仍保留。
