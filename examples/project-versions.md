# 从本地源码到两个独立版本

用一个 `stamp` 工具验证：先让另一个项目引用源码，再发布到临时目录。更新本机命令后，项目仍能按自己的锁调用原版。

## 引用本地源码

准备 [`jr`](../docs/installation.md#运行-jr) 和 PowerShell 7.4+，构建时还需要 Bun。以下命令在同一个新会话中运行。`JR_HOME` 指向临时目录，关闭会话恢复原环境，示例文件保留。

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
jr preview request.yaml
jr run request.yaml
jr marker.stamp hello
jr plugin info marker.mark
```

预览显示 `marker.mark` 和 `hello`。动作的 `result` 与命令打印的内容都是 `{"v":1,"value":"hello"}`。`marker` 是使用方起的别名，换成 `left` 就用 `$left.mark` 和 `jr left.stamp`。

## 发布并安装第一版

在作者目录[构建和发布](../docs/distribution.md#构建与发布)，从临时本机源安装命令：

```powershell
Set-Location "$lab/author"
jr build
node dist/stamp.mjs hello
$feed = Join-Path $env:JR_HOME sources/local/stamp
jr publish dist $feed
Set-Location $lab
jr install stamp
jr stamp hello
```

两次调用都输出 `{"v":1,"value":"hello"}`。将 `app/jr.yaml` 改成按名称引用发行版，保留原请求：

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

动作版本为 `1.0.0`，结果中的 `v` 为 `1`。

## 只更新本机命令

把 `author/jr.yaml` 的 `version` 改为 `2.0.0`，把 `author/mark.mjs` 中的 `v: 1` 改为 `v: 2`。发布后更新本机登记：

```powershell
Set-Location "$lab/author"
jr build
jr publish dist $feed
Set-Location "$lab/app"
jr update --global stamp
jr stamp hello
jr run request.yaml
```

`jr stamp hello` 输出第二版。`jr run request.yaml` 仍按项目锁返回第一版。

## 试用并切换项目版本

保持在 `app/`，使用本机已经取得的第二版：

```powershell
jr plugin list --version marker@2.0.0
jr plugin info marker.mark --version marker@2.0.0
jr preview --version marker@2.0.0 request.yaml
jr run --version marker@2.0.0 request.yaml
jr --version marker@2.0.0 marker.stamp hello
```

再运行 `jr run request.yaml`，结果仍为第一版。执行 `jr update marker` 更新项目锁后，用 `jr run request.yaml` 和 `jr marker.stamp hello` 核对动作和命令都返回第二版。详见[安装与选版](../docs/installation.md#安装与选版)。
