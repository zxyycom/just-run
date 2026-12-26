# 从本地源码到两个独立版本

用一个 `stamp` 工具验证：先让另一个项目引用源码，再发布到临时目录。更新本机命令后，项目仍能按自己的锁调用原版。

## 引用本地源码

准备 PowerShell 7.4+、[JR](../docs/composition/tools.md#运行-jr) 和 Bun。在新会话里用源码或 `just-run.min.mjs` 定义[临时会话函数](../plugins/launcher/README.md#临时使用两个命令)。下面用 `'--'` 把分隔符原样传给 `exec`。

所有步骤在同一会话中运行，`JR_HOME` 指向临时目录。关闭会话恢复原环境，示例文件保留。

```powershell
$lab = [IO.Directory]::CreateTempSubdirectory('jr-').FullName
$env:JR_HOME = Join-Path $lab home
New-Item -ItemType Directory -Path "$lab/author", "$lab/app"
Set-Location $lab
```

`author/jr.yaml` 让命令和动作共用项目版本。为后面的发布示例，先填好项目名、版本和说明。

```yaml
name: stamp
version: 1.0.0
description: 给输入标记实现版本
exports:
  actions:
    mark: ./mark.mjs#mark
  cli:
    stamp: ./main.mjs
```

### 编写命令和动作

`author/mark.mjs` 只收发业务数据：

```js
export const mark = value => ({v: 1, value});
```

`author/main.mjs` 处理命令行输入和输出：

```js
import {mark} from "./mark.mjs";
console.log(JSON.stringify(mark(process.argv[2])));
```

在 `app/jr.yaml` 写 `plugins: {marker: ../author/jr.yaml}`，在 `app/request.yaml` 写 `run: {$marker.mark: hello}`。直接引用本地项目，不需要安装：

```powershell
Set-Location "$lab/app"
global-jr preview request.yaml
global-jr run request.yaml
global-jr exec --in . --from marker '--' stamp hello
global-jr show mark --from marker --in .
```

预览显示 `marker.mark` 和 `hello`。动作的 `result` 与命令打印的内容都是 `{"v":1,"value":"hello"}`。

最后一条查询返回 `alias: marker`、`provider: stamp` 和 `declaration.name: mark`。使用方按自己的别名调用提供方的公开入口，无需向下游转导。

## 发布并安装第一版

在作者目录[构建并发布到临时本机源](../plugins/build/docs/artifacts.md#构建与发布)，然后下载并在临时 `JR_HOME` 中全局启用：

```powershell
Set-Location "$lab/author"
global-jr build
node dist/stamp.mjs hello
$feed = Join-Path $env:JR_HOME sources/local/stamp
global-jr publish dist $feed
Set-Location $lab
global-jr install stamp
global-jr use stamp
global-jr stamp hello
```

`install stamp` [预取发行版](../plugins/install/docs/releases.md#预取发行版)，从 `manifests` 可查到本机清单。`use stamp` 复用制品，在全局清单中写入 `^1.0.0`，锁定 `1.0.0`。两次调用都输出 `{"v":1,"value":"hello"}`。

将 `app/jr.yaml` 改成按发行名 `stamp` 引用，保留本地别名 `marker` 和原请求。这里省略 `version`，允许后面跨主版本更新项目锁：

```yaml
plugins:
  marker: {release: stamp, source: local}
```

```powershell
Set-Location "$lab/app"
global-jr install --in .
global-jr show mark --from marker --in .
global-jr exec --in . --from marker '--' stamp hello
global-jr run request.yaml
```

动作版本为 `1.0.0`，命令和请求结果中的 `v` 都为 `1`。

## 只更新本机命令

把 `author/jr.yaml` 的 `version` 改为 `2.0.0`，把 `author/mark.mjs` 中的 `v: 1` 改为 `v: 2`。全局声明的 `^1.0.0` 不接受第二版，所以发布后用 `--latest` 显式跨版：

```powershell
Set-Location "$lab/author"
global-jr build dist-v2
global-jr publish dist-v2 $feed
Set-Location "$lab/app"
global-jr update stamp --latest
global-jr stamp hello
global-jr exec --in . --from marker '--' stamp hello
global-jr run request.yaml
```

`global-jr stamp hello` 输出第二版。后两条都选 `app/` 的依赖，仍按项目锁返回第一版。

## 试用并切换项目版本

保持在 `app/`。全局更新已将第二版下载到共用的制品存储，可在当前项目临时选用：

```powershell
global-jr show mark --from marker --in . --version 2.0.0
global-jr exec --in . --version 2.0.0 --from marker '--' stamp hello
global-jr preview --version marker@2.0.0 request.yaml
global-jr run --version marker@2.0.0 request.yaml
```

前两条用 `--in .` 和 `--from marker` 选好使用方和直接依赖，所以 `--version` 只填精确版本。查询返回 `version: 2.0.0`，脚本输出 `{"v":2,"value":"hello"}`。

预览和运行请求时，用 `marker@2.0.0` 指明切换哪个依赖。运行结果中的 `v` 为 `2`。只有使用方自己公开了命令，才用 [`jr --version marker@2.0.0 <本项目命令>`](../plugins/install/docs/releases.md#临时试用)。这里的 `stamp` 是作者项目的脚本。

临时选版不传给子项目，也不改锁。去掉 `--version`，确认命令和请求仍返回第一版。按以下步骤持久切换：

```powershell
global-jr update marker --in .
global-jr exec --in . --from marker '--' stamp hello
global-jr run request.yaml
```

更新项目锁后，两次结果中的 `v` 都应为 `2`。详见[安装与选版](../plugins/install/docs/releases.md#安装与选版)。
