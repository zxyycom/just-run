# 使用 JR 发行版

JR 发行依赖由[使用方](dependencies.md#选择使用方)分别锁定。下文用 `global-jr` 管理全局环境，加 `--in .` 管理当前项目。要接入 Node 包，用 [`add` 和 pnpm](dependencies.md#直接使用源码和包)。

- 项目已声明发行依赖：用 [`install --in .`](dependencies.md#恢复已有依赖)恢复声明的版本。
- 要新增依赖：用 `use` [按名称选源](#按名称安装)或[直接指定发行清单](#指定发行清单)，无需先预取。要安装 JR 本身，先看[运行 JR](../../docs/installation/start.md#运行-jr)。
- 先备齐文件、暂不改项目：用[带发行目标的 `install`](#预取发行版)。已有锁时，可[临时试用](#临时试用)另一版，再决定是否[持久切换](#持久切换)。

## 预取发行版

只想先把制品备到本机时，按手里的信息选一条：

| 已知信息 | 命令 |
| --- | --- |
| 源名和发行名 | `global-jr install stamp --source local` |
| 已声明的发行依赖别名和候选版本 | `global-jr install marker@2.0.0 --in .` |
| 发行清单文件 | `global-jr install ./feed/jr.yaml --in .` |

预取会准备指定的 JR 发行版和运行依赖，保留使用方声明、锁和命令链接。用返回的 `name`、`version` 核对版本，从 `manifests` 数组取本机清单路径。安装发行清单不执行目标项目的安装脚本。

**先核对目标**：[包别名](dependencies.md#恢复已有依赖)可能切换实际版本；[作者目录](#从作者目录安装)会触发构建和发布。

## 按名称安装

先[查询发行源](../manager/query.md#查询发行源)，确认发行名和来源。以下示例启用到全局环境，缺件时 `use` 会下载：

- `global-jr use stamp`：首次按[源顺序](#默认目录与自定义源)查找，优先复用该源已下载的匹配版本。若选中 `1.2.0`，默认写入 `^1.2.0`。
- `global-jr use stamp@1.2.0 --source local`：指定来源并固定精确版本。

## 指定发行清单

假设工作目录下有 `feed/` 和 `app/`，前者是[发布得到的完整发行源](../build/artifacts.md#构建与发布)，后者的 `jr.yaml` 只写 `plugins: {}`。选一种方式启用：

- **用命令**：在工作目录运行 `global-jr use ./feed/jr.yaml --in ./app`。清单参数相对工作目录，JR 按发行项目名建立绑定。省略 `--in ./app` 会启用到全局环境。
- **自己指定别名**：将 `app/jr.yaml` 改成 `plugins: {marker: ../feed/jr.yaml}`。这里的路径相对使用方清单。在 `app/` 运行 `global-jr install --in .`。

在 `app/` 运行 `global-jr deps --in .` 核对别名和版本。请保留原发行源供恢复和更新。若指向的是[本地源码清单](dependencies.md#直接使用源码和包)，则直接引用原目录。

## 在本地项目中按名称声明依赖

在使用方的 `jr.yaml` 中，用 `release` 指定发行名，用 `plugins` 下的键给它取本地别名：

```yaml
plugins:
  marker: {release: stamp, version: ^1.2.0, source: local}
```

在使用方目录运行 `global-jr install --in .`，再用 `global-jr deps marker --in .` 核对 `alias: marker`、`name: stamp` 和实际版本。

若 `stamp` 公开了 `mark` 动作，使用方就能写 `run: {$marker.mark: hello}`。其他写法：

- 别名与发行名相同、按默认源顺序查找时，可简写为 `stamp: ^1.2.0`。
- 只在开发时使用，可在 `release` 同级加 [`dev: true`](../../docs/projects/manifest.md#运行依赖与作者命令)，默认交付时排除该绑定。
- 旧声明的 `project` 仍可读。安装不会为改名而重写清单；只把键名换成 `release` 时可沿用原锁，两个键不能并写。

`release` 用于本地使用方。[发布 JR 发行版](../build/artifacts.md#构建与发布)时，交付给下游的发行依赖须用清单地址。完整示例见[发布两个版本](../../examples/project-versions.md)。

## 安装与选版

同一份发行清单中的命令和动作共用版本。更新一方不会改写另一方的锁。

| 范围 | 锁文件 | 更新一个项目 |
| --- | --- | --- |
| 当前项目 | 使用方 `jr.yaml` 同级的 `jr.lock` | `global-jr update marker --in .` |
| 全局环境 | `JR_HOME/jr.lock` | `global-jr update stamp` |

`jr.yaml` 声明允许的版本范围，`jr.lock` 固定实际版本。按名称声明时，`^1.2.0` 允许同一主版本内从 `1.2.0` 起的更新，`~1.2.0` 限定在 `1.2.x`，`1.2.0` 只接受该版。省略范围时可跨主版本。

### 临时试用

对已锁定的 JR 发行依赖，`--version` 从同一来源选取已下载的精确版本。它只影响本次查询或调用，不改声明和锁，也不传给子项目；子项目仍按自己的锁选版。

- **已点名直接依赖**：`show --from` 和 `exec` 临时选版时必须指定 `--in`，版本只写 `--version 2.0.0`。`exec` 的选项写在分隔符 `--` 前，根命令名后的参数原样转交。
- **从本项目选入口或运行请求**：不带 `--from` 的 `show`、`preview` 和 `run` 用 `--version marker@2.0.0`。只有一个项目依赖时可省略别名和 `@`。选版不会把依赖加入本项目的公开列表。

在[两个版本示例](../../examples/project-versions.md#试用并切换项目版本)的 `app/` 中，先预取第二版，再对照默认结果：

```sh
global-jr install marker@2.0.0 --in .
global-jr show mark --from marker --kind action --in . --version 2.0.0
global-jr exec --in . --version 2.0.0 --from marker -- stamp hello
global-jr run --version marker@2.0.0 request.yaml
global-jr exec --in . --from marker -- stamp hello
global-jr run request.yaml
```

查询显示 `2.0.0`，带 `--version` 的命令和请求都返回第二版，最后两条仍按原锁执行。

若使用方自己在 `exports.cli` 声明了调用 `$marker.mark` 的命令，也可用 `jr --version marker@2.0.0 <本项目命令> [参数...]`。上例的 `app` 没有公开命令，直接用 `exec` 调提供方的脚本。

### 持久切换

- 按名称声明的依赖：`global-jr use marker --in .` 优先保留匹配的锁；`global-jr use marker@2.0.0 --in .` 切换并固定精确版本。
- `global-jr update marker --in .` 更新指定依赖。路径依赖重读原清单；按名称声明的依赖从锁定源选取约束内的最高版本。

`update` 省略别名会更新全部依赖，含 pnpm 包。要允许越过约束，加 `--latest`；越界时 JR 将精确版本改为新版，将范围改为以新版起算的 `^` 范围。

用 `global-jr deps marker --in .` 核对来源与版本。更新失败时应保留原锁，按[失败处理](dependencies.md#移除依赖与处理失败)复查。托管服务按原接入方式[另行切换绑定](../../docs/installation/start.md#托管动作换版)。

**更换发行源**：先看使用方的 `jr.yaml`。

- 按名称声明且未写 `source` 时，即使已有锁，也可用 `global-jr use marker@2.0.0 --source local --in .` 改选并写入来源。把 `use` 换成 `install` 只会预取。
- 已声明 `source` 时，`--source` 不能与它冲突。要把同名绑定换成另一份发行清单，先核对新来源，确认可[移除旧绑定](dependencies.md#移除依赖与处理失败)后，再[启用新清单](#指定发行清单)。

若更换的是 JR 本身，先[准备会话函数](../../docs/installation/start.md#临时使用两个命令)。移除旧绑定会撤销受管链接，用会话函数启用新版后再[重新创建链接](commands.md#管理独立命令)。

## 按锁恢复

锁记录来源、精确版本、平台、导出、依赖和制品摘要。首次选版优先当前平台（如 `win32-x64`），其次是发行方提供的 `default`。目录源记录源名和源内相对路径。

换机时用匹配目标平台的锁，配置同名源，备齐锁定制品后，在使用方执行 [`global-jr install --in . --frozen-lockfile`](dependencies.md#恢复已有依赖)。
使用 `versions` 索引时，制品和子依赖的相对地址以各自的版本清单为准。缺件时核对锁定源中的对应路径，JR 不会改查后备源。

父项目升级时，JR 仍按原锁核对来自同一位置、版本和平台的子项目。改绑别名、改变依赖层级或清空本机缓存都不能用来替换同版内容。要交付新内容，请给子项目升版。

## 制品内容仓

`JR_HOME/artifacts/sha256/<摘要>` 按内容保存制品。安装时先核对 SHA-256；已有匹配的内容时，其他项目或版本可直接复用，不必重新下载。`JR_HOME/cache/` 中各版本保留自己的清单、相对路径和依赖关系，用只读硬链接共享文件。内容相同不会合并版本锁，也不会改变选版。

请勿直接修改共享文件。遇到缺失或摘要不符，确认锁定来源可用后，在使用方重新执行 `global-jr install --in .`，或用 `global-jr install` 恢复全局依赖。安装会校验可复用的文件，必要时从来源重新取件；摘要仍不符时停止。

## 默认目录与自定义源

没有 `JR_HOME/sources.yaml` 时，依次查两个**本机目录**：`local`（`sources/local`）、`official`（`sources/official`）。按名称安装时，`<源目录>/<项目名>/jr.yaml` 可直接声明 `artifacts`，也可提供指向各版发行清单的 `versions` 索引。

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

`jr` 下载索引后在本地查找项目名。上例命中后读取该站的 `/catalog/releases/stable/jr.yaml`，再按清单取件。

首次安装只在当前源未收录项目时继续查找，首个命中决定来源。清单无效、项目名或摘要不符都会停止。安装和启用时，`--source` 只用于按名称选源，指定后只查该源，不能与已声明的源冲突。私有源缺项时先核对来源，不要擅自改查公共源。更新沿用锁定的源名，调整顺序不影响已选来源。

## 从作者目录安装

在受信作者目录固定发行版时，将 `JR_HOME` 放在目录外。清单须声明 `name`、精确的 `version`、`description` 和公开入口。制品内容变化时先提高版本号。

| 目的 | 命令与效果 |
| --- | --- |
| 构建并在本机发布 | `global-jr install .` 用 Bun 构建，保存到 `JR_HOME/authors/` 并准备缓存，保留使用方声明和锁 |
| 发布并全局启用 | `global-jr use .` 在上述操作后启用 |
| 联调时跟随源码 | [`global-jr add .`](dependencies.md#直接使用源码和包) |
| 恢复当前项目依赖 | `global-jr install --in .` |

前两种使用内置构建和发布插件，遵循 [`buildRuntime.<命令>.file`](../build/standalone.md#输出文件与入口选择)，会运行[资源准备动作](../build/resources.md#随项目交付资源)。例如从 JR 源码目录安装会得到共享的 `just-run.min.mjs` 和本版资料。

这两种方式跳过自定义 `commands.build` 和 `commands.publish`。需要它们时先[自行构建与发布](../build/artifacts.md#构建与发布)，再[启用发行清单](#指定发行清单)。
