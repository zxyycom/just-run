# 安装与更新

## 运行 jr

准备 Node.js 24.18+。已有 `jr` 时，运行 `jr --help` 查看项目、本地执行和托管命令。

- **拿到独立文件**：用 `node just-run.min.mjs --help` 验证。下文的 `jr` 可以替换成 `node <文件的绝对路径>`。
- **从源码开始**：按[从本仓运行](development.md#从本仓运行)取回源码并恢复依赖，直接用 `node src/cli.ts --help`。需要独立文件或命令链接时，再[构建并安装 jr](#构建并安装-jr)。

有了 `jr`，可以[先运行一个函数](../README.md#运行第一个动作)，也可以[浏览插件与项目](../plugins/README.md)。

## 安装项目

`jr` 按项目安装。要在请求里调用动作，在使用方声明依赖；要从任意目录调用命令，把提供命令的项目装到本机。

| 手里有什么 | 在哪里执行 | 命令 |
| --- | --- | --- |
| 已写好 `plugins` 的[使用方项目](#在本地项目中按名称声明依赖) | 使用方目录 | `jr install` |
| [受信的工具源码](#从作者目录安装) | 作者目录，需要 Bun | `jr install .` |
| [源里已有的项目名](#按名称安装) | 任意目录 | `jr install <项目名>` |
| [带制品的发行清单](#指定发行清单) | 清单所在目录 | `jr install ./jr.yaml` |

安装后用 [`jr plugin list`](projects.md#查公开入口) 查公开入口。要给本机命令创建链接，见[管理独立命令](#管理独立命令)。想先试本地源码，在使用方[直接引用清单](projects.md#本地项目)即可。

## 从作者目录安装

用 [`jr.yaml`](projects.md#项目清单) 声明公开入口，填写 `name`、`version` 和 `description`。在作者目录运行 `jr install .`，或从别处运行 `jr install ./greet`（也支持绝对路径）。安装使用内置构建，把版本快照存到 `JR_HOME/authors/`，登记到本机锁。要执行自定义构建命令，先[构建和发布](distribution.md)，再安装发行清单。

源码变化后提高 `version`，重新执行 `jr install .`。同一来源和版本只能重装相同内容。`jr update --global` 对这类项目使用已保存的快照。

## 按名称安装

先确认[项目源](#默认目录与自定义源)已有对应发行版。`jr install stamp` 按源顺序查找，`jr install stamp --source local` 只查 `local`。本机同名项目只能来自一个来源。

用 `jr <命令名>` 运行本机命令。命令名取自项目的 `exports.cli`，可以和项目名不同。

## 指定发行清单

发行清单用 `artifacts` 列出制品，直接指定它会跳过选源。以下路径也可换成受信的 HTTPS 清单地址：

- **本机命令**：运行 `jr install ./feed/jr.yaml`。
- **项目依赖**：在使用方 `plugins` 下写 `marker: ../feed/jr.yaml`，然后运行 `jr install`。若路径指向本地源码清单，安装时跳过该依赖。

## 在本地项目中按名称声明依赖

在使用方 `jr.yaml` 里用 `project` 指定项目名。下面给 `stamp` 取别名 `marker`，指定来源为 `local`。省略 `source` 时，首次安装按源顺序选择。

```yaml
plugins:
  marker: {project: stamp, source: local}
```

在使用方目录运行 `jr install`。若 `stamp` 公开了 `mark` 动作，就能在请求中写 `run: {$marker.mark: hello}`。完整的源码、发布和使用步骤见[项目版本示例](../examples/project-versions.md)。

`{project, source}` 用于本地使用方，发行清单里的依赖使用清单地址。

## 管理独立命令

安装本机项目时加 `--link`，或事后运行 `jr link <命令名>`。将 `JR_HOME` 下的 `bin/` 加入 `PATH`，就能直接输入命令名。用 `jr unlink <命令名>` 移除链接。

## 安装与选版

| 范围 | 锁文件 | 更新一个项目 |
| --- | --- | --- |
| 当前项目的依赖 | 使用方 `jr.yaml` 同级的 `jr.lock` | 在使用方目录执行 `jr update <依赖别名>` |
| 本机登记 | `JR_HOME/jr.lock` | `jr update --global <项目名>` |

省略更新目标会更新对应范围的全部项目。在项目目录外，`jr update` 操作本机登记。两份锁独立更新；项目尚未锁定某个依赖时，可使用来源匹配的本机版本。托管服务需要管理员另行[激活动作](hosting.md#激活项目动作)。

**临时选版**：`--version 别名@版本` 为当前调用选择已取得的版本，优先于项目锁。只有一个项目依赖时可以省略别名和 `@`。选择只作用于当前项目，子项目仍按自己的锁选版。例如：

```sh
jr run --version marker@2.0.0 request.yaml
jr --version marker@2.0.0 marker.stamp hello
```

**按锁恢复**：锁记录来源、精确版本、平台、导出、依赖和制品摘要。优先选择当前平台（如 `win32-x64`），其次为发行方提供的 `default`。目录源记录源名和源内相对路径。换机时配置同名源，备齐锁定制品后在使用方执行 `jr install`。更新失败保留原锁。

## 默认目录与自定义源

`JR_HOME` 默认为用户主目录下的 `.jr`。没有 `JR_HOME/sources.yaml` 时，依次查两个**本机目录**：`local`（`sources/local`）、`official`（`sources/official`）。按名称安装需要 `<源目录>/<项目名>/jr.yaml` 中的 `artifacts` 和对应制品。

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

首次安装只在当前源未收录项目时继续查找，首个命中决定来源。清单无效、项目名或摘要不符都会停止。指定源时只查该源。更新沿用锁定的源名，调整顺序不影响已选来源。

## 构建并安装 jr

只在当前会话使用 `jr`，用[源码入口](development.md#从本仓运行)就够了。要试用独立文件，准备好源码依赖和 Bun，在仓库根目录新开 PowerShell 7.4+ 会话：

```powershell
$lab = [IO.Directory]::CreateTempSubdirectory('jr-').FullName
$env:JR_HOME = Join-Path $lab home
node src/cli.ts build "$lab/out"
node "$lab/out/just-run.min.mjs" --help
```

一次构建即可运行。要在这个临时环境里试用命令链接，继续在仓库根运行：

```powershell
node src/cli.ts publish "$lab/out" "$lab/jr-feed"
node src/cli.ts install "$lab/jr-feed/jr.yaml" --link
$env:PATH = (Join-Path $env:JR_HOME bin) + [IO.Path]::PathSeparator + $env:PATH
Set-Location $lab
jr --help
```

在源码目录外看到帮助即可。关闭会话恢复原环境，临时目录仍保留。
