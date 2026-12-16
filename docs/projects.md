# 安装和使用项目

下面从源码构建 `jr`，再把同一个函数作为命令和动作交付给另一个项目。已有 `jr` 时，在使用方目录执行 `jr install` 安装清单依赖，或用 `jr install <发行描述>` 登记本机命令。两种方式的差别见[安装与选版](#安装与选版)。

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

两轮都执行[根清单](../jr.yaml)的[构建请求](../requests/build.yaml)，各生成 `just-run.min.mjs`、`generate.mjs` 和 `build.json`。最后应在源码目录之外看到 Just Run 帮助。只想自动核对两轮构建时，在仓库根目录运行 [`node workflows/build.ts`](../workflows/build.ts)。

## 本地项目

在 `$lab` 下建相邻的 `author`、`app` 目录。先写作者的三个文件：

`author/jr.yaml` 让两个入口共用项目版本。可选的 `runtime` 要求运行项目的 Just Run 版本精确匹配，独立制品直接用 Node 启动。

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

```powershell
jr plugin list
jr plugin info marker.mark
```

列表按 `kind` 区分动作和命令，还包括本机公开命令。单项帮助给出所属项目 `stamp`、版本 `1.0.0`、用途和示例。优先看作者提供的 `help`、`schema` 与 `callbacks`；自动补的 `hello` 只演示调用形式。安装后可以离线查，不加载目标模块。`preview` 会加载模块，`jr list` 则连接服务[查托管批次](hosting.md#根据回执继续)。

## 构建与发布

回到作者目录，用 Bun 按入口打包。直接运行独立命令可核对这次构建绑定的实现。

```powershell
Set-Location "$lab/author"
jr build
node dist/stamp.mjs hello
jr publish dist ../feed
```

`build` 默认写入 `dist/`；`publish` 核对清单、`build.json` 与制品摘要后，把文件放到 `feed/1.0.0/`，更新 `feed/jr.yaml`。这是本地发行描述，包含公开入口、制品地址和 SHA-256。发布新版本时保留旧目录；已发布的版本号不能复用。

作者可用 `commands.build` 和 `commands.publish` 指定自定义请求，省略时使用[随附构建插件](../plugins/build/index.ts)。要发布带项目依赖的工具，先让这些依赖指向可安装的发行描述。`install` 由 `jr` 自己处理，只把目标清单当数据读取。开发依赖和输入约定见[项目入口](plugins.md#项目入口)。

### 把固定组合打包成独立入口

`exports.cli` 和 `exports.actions` 也可指向 YAML 请求。要打包成独立制品，使用单个 `run`，在本项目内绑定 JS/TS 函数。用 `slots` 声明嵌套调用，函数通过 `ctx.get` 和 `ctx.call` 按需取值。需要批量、调度、回调声明、嵌套目标的 Schema 校验或原生适配时，使用[动态请求](../README.md#写请求)。

在仓库根运行 [`node workflows/build-composition.ts`](../workflows/build-composition.ts)。示例命令 `sum` 从 `$input` 读到 `["7","2"]`，转换为数字交给 `add`。移出作者目录后，`node sum.mjs 7 2` 仍输出 `9`。同例的 `total.mjs` 直接接收对象。核对 `build.json` 中各自的 `inputs`，每个入口只带自己的 YAML、`compute.mjs` 和 `math.mjs`。

## 安装与选版

**按项目安装**：将 `app/jr.yaml` 改成 `plugins: {marker: ../feed/jr.yaml}`。也可引用受信的 HTTPS 发行描述。安装优先选当前平台（如 `win32-x64`），缺少该平台时才选显式提供的 `default`。

```powershell
Set-Location "$lab/app"
jr install
jr plugin info marker.mark
jr run request.yaml
```

`app/jr.lock` 保存来源、精确版本、平台、导出、依赖和制品地址及摘要。再次 `jr install` 按锁补件。每个使用项目各有自己的锁，内部依赖按所属项目的锁选择。

**试用第二版**：把 `author/jr.yaml` 的 `version` 改为 `2.0.0`，把 `mark.mjs` 中的 `v: 1` 改为 `v: 2`。先登记为本机版本：

```powershell
Set-Location "$lab/author"
jr build
jr publish dist ../feed
Set-Location "$lab/app"
jr install ../feed/jr.yaml
jr stamp hello
jr run request.yaml
```

带发行描述的 `install` 登记本机项目，`jr stamp hello` 输出第二版。`app` 的锁仍指向第一版，所以最后一行返回第一版。要临时选择已经取得的第二版，在当前项目按依赖别名指定：

```powershell
jr plugin info marker.mark --version marker@2.0.0
jr preview --version marker@2.0.0 request.yaml
jr run --version marker@2.0.0 request.yaml
jr --version marker@2.0.0 marker.stamp hello
```

**切换项目版本**：选版顺序是显式选择、项目锁、同来源的本机默认版本。上面的 `--version` 只影响当次调用。再运行以下命令，第一条仍返回第一版，更新后动作和命令都返回第二版。

```powershell
jr run request.yaml
jr update marker
jr run request.yaml
jr marker.stamp hello
```

指定或锁定的版本缺件时，按诊断核对来源，用持有对应锁的项目执行 `jr install`。下载中断、平台不匹配或摘要错误时保留原锁。用 [`node workflows/install.ts`](../workflows/install.ts) 核对两个项目独立更新和失败恢复。

**管理本机命令**：`jr update --global stamp` 按项目名更新本机版本。需要在终端直接输入 `stamp hello` 时，先运行 `jr link stamp`；`jr unlink stamp` 移除链接，仍可用 `jr stamp hello`。默认本机目录是用户主目录下的 `.jr`，链接在其 `bin/`。本例使用 `$env:JR_HOME`，结束后关闭示例会话即可恢复原环境。
