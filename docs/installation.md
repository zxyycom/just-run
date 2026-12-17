# 安装与更新

## 运行 jr

准备 Node.js 24.18+。有[独立文件](distribution.md#独立构建-just-run)时运行 `node ./just-run.min.mjs`；有[源码和依赖](development.md#从本仓运行)时运行 `node ./src/cli.ts`。两者都按 JR 清单选择入口，切换目录后用文件的绝对路径。

| 入口 | 直接用 Node 运行时的 `JR_INVOKED_AS` | 使用的环境 |
| --- | --- | --- |
| `jr` | 不设置（`defaultCli: jr`）或设为 `jr` | 从工作目录向上找最近的 `jr.yaml`，没有项目才使用全局环境 |
| `global-jr` | 设为 `global-jr` | 始终使用全局环境，在项目目录内也一样 |

例如，在新开的 PowerShell 会话设 `$env:JR_INVOKED_AS = 'global-jr'`，再运行 `node ./just-run.min.mjs --help`。用 `$env:JR_INVOKED_AS = $null` 恢复默认入口。未声明的名称会报错，复制或改名不会切换入口。

要直接输入下文的命令名，可用[会话函数](development.md#从本仓运行)或[安装命令链接](#构建并安装-jr)。两者都会为每次调用设置入口名。选定环境后，缺少命令不会转到另一个环境查找。`global-jr run` 如何选择动作，见[从目录找到入口](how-it-works.md#从目录找到入口)。

全局清单是 `JR_HOME/jr.yaml`（`JR_HOME` 默认为 `~/.jr`）；未自定义命令时使用发行版的命令树。下文以这套管理命令为例。

## 检查运行环境

怀疑运行了错误的版本或文件时，用 `global-jr check` 检查当前入口。在没有项目的目录也可用 `jr check` 或 `node ./just-run.min.mjs check`。成功时返回 JSON：`ok` 为 `true`，`entry` 是实际运行的入口文件，`node` 是 Node.js 版本，`required` 是该版 JR 的版本要求。

版本不满足要求时命令以非零状态退出。自检只核对当前进程，不执行项目插件。若命令无法启动，按[运行 jr](#运行-jr)准备入口；要让终端直接识别命令名，见[命令链接](#构建并安装-jr)。

## 安装项目

全局与本地项目共用 `JR_HOME` 的[制品存储](#制品内容仓)，各自维护 `jr.yaml` 和 `jr.lock`。

`install`、`use`、`update`、`remove` 等管理命令沿用入口选定的环境。项目提供这些命令时，`jr install` 恢复最近项目的依赖；同一目录里的 `global-jr install` 恢复全局依赖。要用全局管理命令操作本地项目，显式传 `--project <项目根目录>`。`--project .` 只查当前目录，不向上查找。

| 目标 | 命令 |
| --- | --- |
| 只下载项目及其运行依赖，保留声明、锁和链接 | `global-jr install stamp` |
| 在全局环境使用工具 | `global-jr use stamp` |
| 在当前项目启用依赖，缺件自动下载，写入声明和锁 | `global-jr use stamp --project .` |
| 按当前项目声明和锁恢复依赖，必要时补锁 | `global-jr install --project .` |
| 已有匹配的锁时严格按锁恢复 | `global-jr install --project . --frozen-lockfile` |
| 在约束内更新并切换当前项目的全部依赖 | `global-jr update --project .` |
| 从当前项目声明和锁移除依赖 | `global-jr remove stamp --project .` |

用 `global-jr project list` 查全局已启用的项目，`global-jr plugin list --project .` 查[项目入口](../plugins/README.md#选择查询范围)。单独的终端命令需要[显式创建链接](#管理独立命令)。

## 从作者目录安装

在受信的作者目录中执行 `global-jr use .`，用 Bun 构建、在本机发布并全局启用该版本。清单需声明 `name`、精确的 `version`、`description` 和公开入口。制品内容变化时提高版本号再执行。要跟随源码变化，直接[引用本地清单](projects.md#本地项目)。

目录安装使用内置构建和发布插件，遵循清单中的 [`buildRuntime.<命令>.file`](distribution.md#输出文件与入口选择)。因此从 JR 作者目录安装也只构建一个 `just-run.min.mjs`。需要自定义 `commands.build` 或 `commands.publish` 时，先[自行构建与发布](distribution.md#构建与发布)，再[启用发行清单](#指定发行清单)。

## 按名称安装

用 `global-jr project list --source local` 查看[项目源](#默认目录与自定义源)。首次 `global-jr use stamp` 按源顺序查找，优先复用该源已下载的匹配版本；若选中 `1.2.0`，默认写入 `^1.2.0`。`global-jr use stamp@1.2.0 --source local` 则指定来源并固定精确版本。使用 `global-jr <命令名>` 调用工具，命令名取自 `exports.cli`。

## 指定发行清单

用 `global-jr use ./feed/jr.yaml` 启用[发行清单](distribution.md#构建与发布)。也可以在使用方的 `plugins` 下写 `marker: ../feed/jr.yaml`，再执行 `global-jr install --project .`。本地源码清单可直接按路径引用。

## 在本地项目中按名称声明依赖

```yaml
plugins:
  marker: {project: stamp, version: ^1.2.0, source: local}
```

在使用方目录运行 `global-jr install --project .`。若 `stamp` 公开了 `mark` 动作，就能在请求中写 `run: {$marker.mark: hello}`。依赖同名且按默认源顺序查找时，可以用 `stamp: ^1.2.0`。详见[发布两个版本](../examples/project-versions.md)。

## 管理独立命令

全局启用提供 `notes` 的项目后就能用 `global-jr notes`。要直接输入 `notes`，还需创建链接并让终端能找到它。

1. 启用后按命令名运行 `global-jr link notes`。链接位于 `JR_HOME/bin`。运行 `global-jr unlink notes` 只撤销该链接，项目仍可通过 `global-jr notes` 调用。
2. 若命令目录还不在 PATH，先用 `global-jr setup` 预览，核对 `bin`、配置目标和 `status`。确认后运行 `global-jr setup --apply`，再打开读取了新环境的终端，用 `notes --help` 验证。
3. 要撤销路径设置，保持相同的 `JR_HOME` 和配置目标，运行 `global-jr setup --remove`。它只移除匹配的受管设置，保留其他配置和命令链接。`--apply` 和 `--remove` 互斥。

### 从旧版成对链接升级

旧版的 `link jr` 会同时创建 `jr` 和 `global-jr`。如果用过这种方式，先备好新版 `just-run.min.mjs` 和发行清单。保持原来的 `JR_HOME`，在没有同名函数的 PowerShell 会话中按以下顺序升级：

1. **升级前**，用旧版 `global-jr unlink jr` 一次撤销两个受管链接。若撤销失败，或 `JR_HOME/bin` 中仍有同名文件，先停下核对文件来源，不要覆盖或删除冲突文件。
2. 在新版文件所在目录设 `$env:JR_INVOKED_AS = 'global-jr'`。原发行地址已提供符合版本约束的新版时，运行 `node ./just-run.min.mjs update just-run`。要更换发行地址，先确认旧绑定名和新清单，再依次执行 `node ./just-run.min.mjs remove just-run` 和 `node ./just-run.min.mjs use ./feed/jr.yaml`。这里的 `just-run` 是全局清单中的依赖名。
3. 确认已切换到导出两个入口的版本，按需分别执行 `node ./just-run.min.mjs link jr` 和 `node ./just-run.min.mjs link global-jr`。清除会话设置（`$env:JR_INVOKED_AS = $null`）后用对应命令的 `--help` 验证。以后 `unlink` 只撤销指定的链接。

### 选择路径配置

`global-jr setup` 默认只预览，不创建目录或写配置。`--apply` 在需要时创建 `bin` 目录；重复应用同一设置不会重复添加。配置持久化到当前用户，已打开的终端不会自动更新。

- **Windows**：默认更新当前用户的 PATH，用 `JR_MANAGED_BIN` 标记由 `jr` 添加的目录。原本就有的路径不由 `jr` 接管。
- **POSIX shell**：默认写入 `~/.profile` 的受管区块。若 shell 读取其他启动文件，用 `--profile <文件>` 指定，例如先执行 `global-jr setup --profile ~/.zprofile`，确认后执行 `global-jr setup --profile ~/.zprofile --apply`，撤销时用 `global-jr setup --profile ~/.zprofile --remove`。在 Windows 显式指定 `--profile` 也会选择 shell 文件。

临时设置 `JR_HOME` 只会改变命令目录等数据路径，**不会隔离用户 PATH 或默认启动文件**。仅试用时可按[临时会话示例](#构建并安装-jr)操作。

## 安装与选版

| 范围 | 锁文件 | 更新一个项目 |
| --- | --- | --- |
| 当前项目 | 使用方 `jr.yaml` 同级的 `jr.lock` | `global-jr update marker --project .` |
| 全局环境 | `JR_HOME/jr.lock` | `global-jr update stamp` |

`jr.yaml` 声明允许的版本范围，`jr.lock` 固定实际版本。按名称声明时，`^1.2.0` 允许同一主版本内从 `1.2.0` 起的更新，`~1.2.0` 限定在 `1.2.x`，`1.2.0` 只接受该版。省略范围时可跨主版本。

- `install` 不带目标时复用符合声明的锁。对按名称声明的依赖，`global-jr install marker@2.0.0 --project .` 只预取该版；`global-jr use marker --project .` 优先保留匹配的锁，`global-jr use marker@2.0.0 --project .` 则切换并固定版本。路径依赖要固定版本时，直接指定对应版本的发行清单。
- `update` 按依赖别名更新，省略别名则更新全部。默认从原源选择满足约束的最高版本并切换。`--latest` 允许越过约束；越界时将精确版本改为新版本，范围改为以新版起算的 `^` 范围。托管服务需管理员另行[激活动作](hosting.md#激活项目动作)。

**临时选版**：对已锁定的发行项目，`--version 别名@版本` 从同一来源选择已下载的精确版本，不改声明和锁。只有一个项目依赖时可以省略别名和 `@`。选择只作用于当前项目，子项目仍按自己的锁选版。例如：

```sh
global-jr run --version marker@2.0.0 request.yaml
jr --version marker@2.0.0 marker.stamp hello
```

**按锁恢复**：锁记录来源、精确版本、平台、导出、依赖和制品摘要。优先选择当前平台（如 `win32-x64`），其次为发行方提供的 `default`。目录源记录源名和源内相对路径。换机时配置同名源，备齐锁定制品后在使用方执行 `global-jr install --project . --frozen-lockfile`。更新失败保留原锁。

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

首次安装只在当前源未收录项目时继续查找，首个命中决定来源。清单无效、项目名或摘要不符都会停止。指定源时只查该源。更新沿用锁定的源名，调整顺序不影响已选来源。

## 构建并安装 jr

临时调用可用[会话函数](development.md#从本仓运行)。要验证一个文件的两个入口及安装后的链接，准备好源码依赖和 Bun，在仓库根新开 PowerShell 7.4+ 会话，避免同名函数遮住稍后创建的链接：

```powershell
$lab = [IO.Directory]::CreateTempSubdirectory('jr-').FullName
$env:JR_HOME = Join-Path $lab home
$env:JR_INVOKED_AS = $null
node src/cli.ts build "$lab/out"
$entry = Join-Path $lab out/just-run.min.mjs
Push-Location examples/command-tree
try {
  node $entry notes count "Quick start"
  $env:JR_INVOKED_AS = 'global-jr'
  node $entry plugin list
  node $entry plugin list --project .
} finally { Pop-Location }
```

默认入口在笔记项目中输出 `11`。切到全局入口后，空的全局环境返回 `[]`；加 `--project .` 应列出笔记项目的命令 `notes` 和动作 `count`。发布时保留 `out/` 中的 `just-run.min.mjs` 和 `build.json`。

在同一会话中保持全局入口，回到仓库根发布并分别创建链接。验证前清除入口变量，让链接各自选择启动参数：

```powershell
node src/cli.ts publish "$lab/out" "$lab/jr-feed"
node $entry use "$lab/jr-feed/jr.yaml"
node $entry link jr
node $entry link global-jr
$env:JR_INVOKED_AS = $null
$env:PATH = (Join-Path $env:JR_HOME bin) + [IO.Path]::PathSeparator + $env:PATH
Push-Location examples/command-tree
try {
  jr notes count "Quick start"
  global-jr plugin list --project .
} finally { Pop-Location }
```

`use` 启用项目。两条命令应分别输出 `11` 和笔记项目的入口列表。只需一个命令时，只创建并验证对应链接。运行 `global-jr unlink jr` 后，`global-jr --help` 仍可用。要撤销剩下的链接，设 `$env:JR_INVOKED_AS = 'global-jr'` 后运行 `node $entry unlink global-jr`。关闭会话恢复原环境，临时目录仍保留。
