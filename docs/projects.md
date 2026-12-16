# 安装和使用项目

从源码构建 `jr`，再用 `stamp` 示例把同一函数交付为命令和动作。已有 `jr` 和发行描述时，可直接看[安装与选版](#安装与选版)。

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

在[上一步](#构建并安装-jr)的临时目录 `$lab` 下新建相邻的 `author` 和 `app` 目录。先写作者的三个文件：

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

在[本地项目](#本地项目)的 `app/` 目录运行：

```powershell
jr plugin list
jr plugin info marker.mark
```

`plugin list` 按 `kind` 区分动作和命令，默认还列出本机公开命令。[显式选版](#安装与选版)只查当前项目。`plugin info` 显示项目、版本、用途和示例。自动补的 `hello` 只演示调用形式，输入要求看作者提供的 `help`、`schema` 与 `callbacks`。

安装后可离线查询，不加载目标模块。`jr list` 则连接服务[查托管批次](hosting.md#根据回执继续)。

## 构建与发布

在 `author/` 中用 Bun 按入口打包。发布需要 `name`、精确的 `version` 和 `description`。先单独执行打包后的命令，确认输出与本地项目一致：

```powershell
Set-Location "$lab/author"
jr build
node dist/stamp.mjs hello
jr publish dist ../feed
```

`build` 默认写入作者目录的 `dist/`。`publish dist ../feed` 核对清单、`build.json` 与制品摘要后，把文件放入 `$lab/feed/1.0.0/`，更新本地发行描述 `$lab/feed/jr.yaml`（公开入口、制品地址和 SHA-256）。省略两个参数时默认发布到作者目录内的 `feed/`。同一发行目录保留旧版，已发布的版本号不能复用。

作者可用 `commands.build` 和 `commands.publish` 指定自定义请求，省略时使用[随附构建插件](../plugins/build/index.ts)。要发布带项目依赖的工具，先让这些依赖指向可安装的发行描述。`install` 由 `jr` 自己处理，只把目标清单当数据读取。开发依赖和输入约定见[项目入口](plugins.md#项目入口)。

### 把固定组合打包成独立入口

`exports.cli` 和 `exports.actions` 也可指向 YAML 请求。要打包成独立制品，使用不带调度的单个 `run`，只调用本项目内的 JS/TS 函数。用 `slots` 声明嵌套调用，函数通过 `ctx.get` 和 `ctx.call` 按需取值。若需要批量、调度、回调声明、内部函数的 Schema 校验或原生适配，改用[项目内的动态组合](plugins.md#项目入口)。

在仓库根运行 [`node workflows/build-composition.ts`](../workflows/build-composition.ts)。示例命令 `sum` 从 `$input` 读到 `["7","2"]`，转换为数字交给 `add`。移出作者目录后，`node sum.mjs 7 2` 仍输出 `9`。同例的 `total.mjs` 直接接收对象。核对 `build.json` 中各自的 `inputs`，每个入口只带自己的 YAML、`compute.mjs` 和 `math.mjs`。

## 安装与选版

| 目的 | 命令 | 选版依据 |
| --- | --- | --- |
| 安装当前项目的依赖 | `jr install` | 按 `jr.yaml` 中的依赖别名写入项目 `jr.lock`，重装按锁补件。用 `jr update marker` 更新别名 `marker` |
| 登记本机项目 | `jr install <发行描述>` | 按项目名登记到 `JR_HOME`，同来源重装沿用本机锁。用 `jr update --global stamp` 更新项目 `stamp` |

**按项目安装**：接着[发布示例](#构建与发布)，把 `app/jr.yaml` 改成 `plugins: {marker: ../feed/jr.yaml}`。也可引用受信的 HTTPS 发行描述。优先选当前平台（如 `win32-x64`），缺少时才选显式提供的 `default`。

```powershell
Set-Location "$lab/app"
jr install
jr plugin info marker.mark
jr run request.yaml
```

`app/jr.lock` 保存来源、精确版本、平台、导出、依赖和制品地址及摘要。内部依赖按所属项目的锁选择。直接引用本地源码清单时，`jr install` 跳过该依赖。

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

`jr stamp hello` 使用刚登记的本机命令，输出第二版。`app` 的锁仍指向第一版，所以 `jr run request.yaml` 返回第一版。

**临时选版**：`--version` 按依赖别名选择已取得的版本，只影响本次调用。显式选版时，公开命令、`plugin list` 和 `plugin info` 都需要项目清单 `jr.yaml`，只查当前项目；省略选版时还能发现本机公开命令。

```powershell
jr plugin list --version marker@2.0.0
jr plugin info marker.mark --version marker@2.0.0
jr preview --version marker@2.0.0 request.yaml
jr run --version marker@2.0.0 request.yaml
jr --version marker@2.0.0 marker.stamp hello
```

**更新项目锁**：显式选版优先，其次用项目锁，无锁时可用同来源的本机默认版本。下面第一条仍返回第一版，更新后动作和命令都返回第二版。

```powershell
jr run request.yaml
jr update marker
jr run request.yaml
jr marker.stamp hello
```

指定或锁定的版本缺件时，按诊断核对来源，用持有对应锁的项目执行 `jr install`。下载中断、平台不匹配或摘要错误时保留原锁。用 [`node workflows/install.ts`](../workflows/install.ts) 核对两个项目独立更新和失败恢复。

**管理本机命令**：`jr link stamp` 创建命令链接，`jr unlink stamp` 移除链接，仍可用 `jr stamp hello`。直接运行 `stamp hello` 还需将 `JR_HOME` 下的 `bin/` 加入 `PATH`。`JR_HOME` 默认是用户主目录下的 `.jr`。关闭示例会话可恢复原环境，临时目录仍保留。
