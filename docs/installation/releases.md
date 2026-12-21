# 使用 JR 发行版

以下示例用 `global-jr` 管理全局环境，带 `--project .` 的命令管理当前目录的[使用方项目](start.md#安装项目)。包依赖由 [pnpm](dependencies.md#pnpm-与工作区) 选版，不能用 `use`、`--source` 或 `--version` 管理。

## 预取发行版

只想先把制品备到本机时，按手里的信息选一条：

| 已知信息 | 命令 |
| --- | --- |
| 源名和项目名 | `global-jr install stamp --source local` |
| 已声明的发行依赖别名和候选版本 | `global-jr install marker@2.0.0 --project .` |
| 发行清单文件 | `global-jr install ./feed/jr.yaml --project .` |

这些命令会准备指定的 JR 发行版和运行依赖，返回 `name`、`version` 和本机清单路径 `projects`，保留使用方声明、锁和命令链接。安装发行清单不执行目标项目的安装脚本。先核对别名来源：[包别名](dependencies.md#恢复已有依赖)可能切换实际版本；[作者目录](#从作者目录安装)会触发构建和发布。

## 按名称安装

用 `global-jr project list --source local` 查看[项目源](#默认目录与自定义源)。无需先预取，缺件时 `use` 会下载。首次 `global-jr use stamp` 按源顺序查找，优先复用该源已下载的匹配版本；若选中 `1.2.0`，默认写入 `^1.2.0`。`global-jr use stamp@1.2.0 --source local` 则指定来源并固定精确版本。

## 指定发行清单

用 `global-jr use ./feed/jr.yaml` 启用[发行清单](../distribution/build.md#构建与发布)。也可以在使用方的 `plugins` 下写 `marker: ../feed/jr.yaml`，再执行 `global-jr install --project .`。本地源码清单可直接按路径引用。

## 在本地项目中按名称声明依赖

```yaml
plugins:
  marker: {project: stamp, version: ^1.2.0, source: local}
```

在使用方目录运行 `global-jr install --project .`。若 `stamp` 公开了 `mark` 动作，就能在请求中写 `run: {$marker.mark: hello}`。依赖同名且按默认源顺序查找时，可以用 `stamp: ^1.2.0`。详见[发布两个版本](../../examples/project-versions.md)。

## 安装与选版

命令和动作共用项目版本。全局和本地项目分别锁定，更新一方不会改写另一方的锁。

| 范围 | 锁文件 | 更新一个项目 |
| --- | --- | --- |
| 当前项目 | 使用方 `jr.yaml` 同级的 `jr.lock` | `global-jr update marker --project .` |
| 全局环境 | `JR_HOME/jr.lock` | `global-jr update stamp` |

`jr.yaml` 声明允许的版本范围，`jr.lock` 固定实际版本。按名称声明时，`^1.2.0` 允许同一主版本内从 `1.2.0` 起的更新，`~1.2.0` 限定在 `1.2.x`，`1.2.0` 只接受该版。省略范围时可跨主版本。

### 临时试用

对已锁定的 JR 发行依赖，`--version 别名@版本` 从同一来源选取已下载的精确版本，只影响本次查询或调用，不改声明和锁。仅有一个项目依赖时可省略别名和 `@`。子项目仍按自己的锁选版。

在[两个版本示例](../../examples/project-versions.md#试用并切换项目版本)的 `app/` 中，先预取第二版，再对照默认结果：

```sh
global-jr install marker@2.0.0 --project .
global-jr plugin info marker.mark --project . --version marker@2.0.0
global-jr run --version marker@2.0.0 request.yaml
jr --version marker@2.0.0 marker.stamp hello
global-jr run request.yaml
```

`run --version` 和 `jr --version` 都返回第二版的结果，最后一条仍按原锁执行。

### 持久切换

- 按名称声明的依赖：`global-jr use marker --project .` 优先保留匹配的锁；`global-jr use marker@2.0.0 --project .` 切换并固定精确版本。按路径引用时，直接指定对应版本的发行清单。
- `global-jr update marker --project .` 从锁定源选择满足约束的最高版本并切换。省略别名会更新全部依赖，含 pnpm 包。要允许越过约束，加 `--latest`；越界时 JR 将精确版本改为新版，将范围改为以新版起算的 `^` 范围。

用 `global-jr project info marker --project .` 核对来源与版本。更新失败时应保留原锁，按[失败处理](dependencies.md#移除依赖与处理失败)复查。托管服务按原接入方式[另行切换绑定](start.md#托管动作换版)。

## 按锁恢复

锁记录来源、精确版本、平台、导出、依赖和制品摘要。首次选版优先取当前平台（如 `win32-x64`），其次取发行方提供的 `default`。目录源记录源名和源内相对路径。换机时用匹配目标平台的锁，配置同名源，备齐锁定制品后，在使用方执行 [`global-jr install --project . --frozen-lockfile`](dependencies.md#恢复已有依赖)。

## 制品内容仓

`JR_HOME/artifacts/sha256/<摘要>` 按内容保存制品。安装时先核对 SHA-256；已有匹配的内容时，其他项目或版本可直接复用，不必重新下载。`JR_HOME/cache/` 中各版本保留自己的清单、相对路径和依赖关系，用只读硬链接共享文件。内容相同不会合并版本锁，也不会改变选版。

请勿直接修改共享文件。遇到缺失或摘要不符，确认锁定来源可用后，在使用方重新执行 `global-jr install --project .`，或用 `global-jr install` 恢复全局依赖。安装会校验可复用的文件，必要时从来源重新取件；摘要仍不符时停止。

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

想固定一份发行版时，在受信的作者目录中运行 `global-jr install .` 或 `global-jr use .`。两者都用 Bun 构建并在本机发布，`install .` 将版本保存在 `JR_HOME/authors/` 并准备本机缓存，不改使用方的声明和锁；`use .` 还会全局启用。日常联调用 [`global-jr add .`](dependencies.md#直接使用源码和包)；恢复当前项目依赖用 `global-jr install --project .`。

清单需声明 `name`、精确的 `version`、`description` 和公开入口。制品内容变化时提高版本号再执行。要跟随源码变化，直接[引用本地清单](../projects/create.md#本地项目)。

将 `JR_HOME` 放在作者目录外。目录安装使用内置构建和发布插件，遵循清单中的 [`buildRuntime.<命令>.file`](../distribution/standalone.md#输出文件与入口选择)，跳过自定义 `commands.build` 和 `commands.publish`，仍会运行声明的[资源准备动作](../distribution/resources.md#随项目交付资源)。从 JR 作者目录安装可得到共享的 `just-run.min.mjs` 和本版资料。需要自定义 `commands.build` 或 `commands.publish` 时，先[自行构建与发布](../distribution/build.md#构建与发布)，再[启用发行清单](#指定发行清单)。
