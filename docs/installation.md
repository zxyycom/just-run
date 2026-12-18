# 安装与更新

## 运行 jr

已安装两个命令时，直接用 `jr --help` 查看当前环境，用 `global-jr --help` 查看全局命令。要试用单文件，准备 Node.js 24.18+，在文件所在目录运行 `node ./just-run.min.mjs --help`。

| 入口 | 直接用 Node 运行时的 `JR_INVOKED_AS` | 使用的环境 |
| --- | --- | --- |
| `jr` | 不设置（`defaultCli: jr`）或设为 `jr` | 从工作目录向上找最近的 `jr.yaml`，没有项目才使用全局环境 |
| `global-jr` | 设为 `global-jr` | 始终使用全局环境，在项目目录内也一样 |

选定环境后，缺少命令不会转到另一个环境查找。`global-jr run` 如何选择动作，见[从目录找到入口](how-it-works.md#从目录找到入口)。全局清单是 `JR_HOME/jr.yaml`（`JR_HOME` 默认为 `~/.jr`）。下文使用发行版默认的全局命令；若全局清单自定义了命令，先用 `global-jr --help` 核对实际入口。

### 临时使用两个命令

只有单文件时，在文件所在目录新开 PowerShell 7.4+ 会话，粘贴以下定义。若从[源码运行](development.md#从本仓运行)，则在仓库根把第一行的路径换成 `./src/cli.ts`。函数记录入口的绝对路径，切换目录后仍按当前工作目录查找项目。

```powershell
$jrEntry = (Resolve-Path ./just-run.min.mjs).Path
function jr {
  $previous = $env:JR_INVOKED_AS
  try {
    $env:JR_INVOKED_AS = $MyInvocation.MyCommand.Name
    if ($MyInvocation.ExpectingInput) { $input | node $jrEntry @args }
    else { node $jrEntry @args }
  } finally { $env:JR_INVOKED_AS = $previous }
}
${function:global-jr} = ${function:jr}
```

运行 `global-jr check` [核对入口](#检查运行环境)。函数可转发[管道中的文本输入](../plugins/cli/README.md#用文件或标准输入调用动作)；传字面量 `--` 时写成 `'--'`。关闭会话即撤销函数。要长期使用，见[构建并安装 jr](#构建并安装-jr)。

## 查阅本机文档

运行 `global-jr check`，按手里的文件选择入口：

| 手里的文件 | 从哪里读 |
| --- | --- |
| JR 完整发行版或源码 | 打开 `readme` 指向的 [README](../README.md)，可离线查[清单](projects.md)、[请求语法](request-syntax.md)、[插件开发](plugins.md)和[示例](../examples/README.md) |
| 单独的 `just-run.min.mjs` | 没有 `readme` 时，可用命令帮助和[内嵌 Skill](#获取随版-skill)。完整资料需保留同版资源目录和文件 |
| 已接入的工具 | 用 `global-jr project info <别名>` 查 `directory`，项目依赖加 `--project .`。从该目录打开作者随附的 `README.md`、示例或其他资源 |
| 只下载的项目 | `install` 返回的 `projects` 列出本机清单路径，随附资料与清单放在一起 |

发行版中标有“联网”的链接指向源码仓库。要改写示例或运行构建，先将示例连同依赖复制到自己的工作目录，保留相对路径。

## 获取随版 Skill

独立文件内含构建时的 [Just Run Skill](../skills/just-run/SKILL.md)。运行 `global-jr skill` 会把完整 Markdown 写到标准输出。在使用默认全局命令的目录也可以运行 `jr skill` 或 `node ./just-run.min.mjs skill`。在项目内使用单文件时，按[入口选择](#运行-jr)指定 `global-jr`。

可以直接把输出交给助手阅读。要让支持 Skill 的客户端持续发现它，按客户端约定将原文（含开头的元数据）保存到技能目录下的 `just-run/SKILL.md`。升级 JR 后重新取出并核对差异；JR 不会自动改写客户端里的副本。

## 检查运行环境

`global-jr check` 不执行目标项目插件。成功时返回 JSON：`ok` 为 `true`，`entry` 是实际运行的入口文件，`node` 是 Node.js 版本，`required` 是该版 JR 对 Node.js 的要求。版本不符时以非零状态退出。随版 README 和 Skill 文件都在时，还会返回本机 [`readme` 路径](#查阅本机文档)。

## 安装项目

先选**使用方**。以下 `global-jr` 命令省略 `--project` 时管理全局环境（`JR_HOME` 下的本地项目），不是当前目录。`--project .` 指定当前目录，不向上查找；目标路径仍相对执行命令的工作目录解析。新建纯 JR 使用方时，在空目录的 `jr.yaml` 写 `plugins: {}`。只有 `package.json` 的项目可直接用 `add`、`install`、`update`、`remove`；`use` 和项目查询需要 `jr.yaml`。

| 我手里有 | 怎么接入 | 更新依据 |
| --- | --- | --- |
| 正在修改的工具目录 | `global-jr add ../tool --project .` | 跟随源码，修改后直接重跑 |
| [插件包](distribution.md#交付可组合的插件包)或 Node 包名 | `global-jr add ./tool.tgz --project .` 或 `global-jr add stamp@1.2.0 --project .` | pnpm 写入 `package.json` 和 `pnpm-lock.yaml`，添加后即可使用 |
| 已配置的 [JR 发行源](#按名称安装)或发行清单 | `global-jr use stamp --project .` 或 `global-jr use ./feed/jr.yaml --project .` | 使用方的 `jr.lock` 固定版本 |

接入 JR 工具后核对返回的 `file`（使用方清单）。`tools` 列出源码或包的清单路径和入口，`packages` 与 `releases` 分别报告包和 JR 发行依赖的版本变化，按本次操作返回。用 `global-jr project list --project .` 找别名，`global-jr project info <别名> --project .` [查实际目录和入口](../plugins/README.md#读取查询结果)。全局接入时，两次查询都去掉 `--project .`。要直接输入工具名，再[部署短命令](#管理独立命令)。

### 直接使用源码和包

`add` 不代装作者的开发依赖。有依赖时先在受信的作者目录运行 `global-jr install --project .`。再用 `global-jr add .` 接入全局环境，或在使用方运行 `global-jr add ../tool --project .`。保留原目录，修改实现后重新调用即可。

**指定本地子目录**：写 `./tool`。裸名 `tool` 会按包名交给 pnpm，可能访问包源。

- 工具目录只有 `jr.yaml`、没有 `package.json` 时，直接[引用本地清单](projects.md#本地项目)，无需 pnpm。
- Node 目录、包名和本地 `.tgz` 或 `.tar.gz` 由 pnpm 管理。接入压缩包还需系统 tar。包根有 `jr.yaml` 时，`add` 在使用方建立 [`package` 绑定](projects.md#包依赖与默认动作)，沿用已声明的别名，否则取包名末段（如 `@team/stamp` 取 `stamp`）。没有 JR 清单的普通库只添加为 Node 依赖。

例：在上述空白使用方旁放一份[笔记项目](../examples/command-tree/jr.yaml)副本 `command-tree/`。在使用方运行：

```sh
global-jr add ../command-tree --project .
global-jr project info notebook --project .
jr notebook.notes count "Quick start"
```

`notebook` 是依赖别名，`notes` 是命令名，结果为 `11`。这里没有声明 `exports`，所以按别名公开。已有 `exports` 的项目可[自行挂载并改名](projects.md#组合已有命令)。只想试装候选包，也用独立的使用方目录，见[源码与包对照](../examples/README.md#从源码联调到插件包)。

### pnpm 与工作区

在 PATH 中提供 **pnpm 11.9.0**。Windows 下 JR 直接找 `pnpm.exe` 或 PATH 目录里的 `node_modules/pnpm/bin/pnpm.mjs`，不通过 `.ps1` 或 `.cmd`。JR 不自动安装或切换管理器。

工作区用 `pnpm-workspace.yaml` 声明成员，使用根目录的共享锁和默认隔离式 `node_modules`。例如在根目录运行 `global-jr install --project ./apps/a` 只恢复成员 A，不给相邻成员补装依赖；共享锁和存储可能变化。遇到管理器声明、成员范围、锁文件或目录重定向冲突，先核对报错中的路径，不要删锁重试。

JR 调用 pnpm 时禁用生命周期脚本和自定义 pnpmfile 钩子。查询和执行不隐式安装。包名可能访问配置的包源，先核对私有包来源；`--source` 只选择 JR 发行源。预览会加载模块，构建也可能执行作者代码，只操作受信项目。

### 恢复依赖与使用 JR 发行源

在使用方根目录操作。先区分恢复已有声明、改包依赖和预取发行版：

| 命令 | 实际影响 |
| --- | --- |
| `global-jr install --project .` | 按声明恢复，必要时补锁。无需先解析项目命令树。有 `package.json` 就会调用 pnpm，即使没有 `package` 绑定 |
| `global-jr install --project . --frozen-lockfile` | 按匹配的锁恢复且不改锁：pnpm 项目需要 `pnpm-lock.yaml`，JR 发行依赖需要 `jr.lock`，纯源码引用不要求发行锁。仍可下载和写入模块，不冻结目录源码 |
| `global-jr install lib --project .` | 先查 `plugins.lib`。若为 `package` 绑定，交给 pnpm，可能改声明、锁和实际版本；若为 JR 发行依赖或未绑定的名称，只下载发行版 |
| `global-jr install ./feed/jr.yaml --project .` | 按发行清单只下载；传入[作者目录](#从作者目录安装)则会先构建和本机发布 |

`--frozen-lockfile` 只用于无目标的 `install`。包依赖由 pnpm 选版；`use`、`--source` 和临时选版 `--version` 用于 JR 发行版。不同来源占用同一别名时先核对绑定，给新依赖换别名；不要把私有源缺项当作改查公共源的许可。

| 目标 | 命令 |
| --- | --- |
| 只预取 JR 发行版及其运行依赖，保留声明、锁和链接 | `global-jr install stamp --source local` |
| 在全局环境使用工具 | `global-jr use stamp` |
| 在当前项目启用依赖，缺件自动下载，写入声明和锁 | `global-jr use stamp --project .` |
| 按别名只更新一个依赖 | `global-jr update stamp --project .` |
| 在约束内更新并切换当前项目的全部依赖 | `global-jr update --project .` |
| 从当前项目声明和锁移除依赖 | `global-jr remove stamp --project .` |

全局移除还会撤销该工具的受管链接；只撤销链接用 `unlink`。移除目录引用不会删除作者源码。

**操作失败时**，JR 尝试撤回本次声明、锁和受管链接的改动；涉及 pnpm 时还会从备份恢复目标和共享的 `node_modules`。已下载的制品和包存储可能保留。不要并行编辑同一工作区的依赖；遇到并发修改或恢复失败，保留报错中的备份，复查声明、锁、实际加载版本和原命令再重试。

## 从作者目录安装

想固定一份发行版时，在受信的作者目录中运行 `global-jr install .` 或 `global-jr use .`。两者都用 Bun 构建并在本机发布，`install .` 只保存版本，`use .` 还会全局启用。日常联调用 [`global-jr add .`](#直接使用源码和包)；恢复当前项目依赖用 `global-jr install --project .`。

清单需声明 `name`、精确的 `version`、`description` 和公开入口。制品内容变化时提高版本号再执行。要跟随源码变化，直接[引用本地清单](projects.md#本地项目)。

目录安装使用内置构建和发布插件，遵循清单中的 [`buildRuntime.<命令>.file`](distribution.md#输出文件与入口选择)，也会运行声明的[资源准备动作](distribution.md#随项目交付资源)。从 JR 作者目录安装可得到共享的 `just-run.min.mjs` 和本版资料。需要自定义 `commands.build` 或 `commands.publish` 时，先[自行构建与发布](distribution.md#构建与发布)，再[启用发行清单](#指定发行清单)。

## 按名称安装

用 `global-jr project list --source local` 查看[项目源](#默认目录与自定义源)。首次 `global-jr use stamp` 按源顺序查找，优先复用该源已下载的匹配版本；若选中 `1.2.0`，默认写入 `^1.2.0`。`global-jr use stamp@1.2.0 --source local` 则指定来源并固定精确版本。

## 调用全局工具

`global-jr <命令名>` 优先匹配 `global-jr --help` 列出的子命令，再查依赖的公开命令。**`global-jr remove stamp` 会移除依赖 `stamp`**，即使某个工具也导出了 `remove`。

重名时用 `global-jr project run <依赖别名> <命令名> [参数...]`。别名取自全局清单的 `plugins`，命令名取自该依赖的公开入口。例如 `global-jr project run notes remove --help` 将 `--help` 交给 `notes` 的 `remove`。找不到指定依赖或命令时直接报错。

## 指定发行清单

用 `global-jr use ./feed/jr.yaml` 启用[发行清单](distribution.md#构建与发布)。也可以在使用方的 `plugins` 下写 `marker: ../feed/jr.yaml`，再执行 `global-jr install --project .`。本地源码清单可直接按路径引用。

## 在本地项目中按名称声明依赖

```yaml
plugins:
  marker: {project: stamp, version: ^1.2.0, source: local}
```

在使用方目录运行 `global-jr install --project .`。若 `stamp` 公开了 `mark` 动作，就能在请求中写 `run: {$marker.mark: hello}`。依赖同名且按默认源顺序查找时，可以用 `stamp: ^1.2.0`。详见[发布两个版本](../examples/project-versions.md)。

## 管理独立命令

全局启用提供 `notes` 的项目后就能用 `global-jr notes`。要直接输入 `notes`，还需创建链接并让终端能找到它。**源码和包的链接会记录创建它的 JR 入口路径**，请用长期保留的入口执行 `link`。

1. 全局接入后按命令名运行 `global-jr link notes`。返回的 `file` 是 `JR_HOME/bin` 中的启动文件。运行 `global-jr unlink notes` 只撤销该链接，项目仍可通过 `global-jr notes` 调用。
2. 若命令目录还不在 PATH，先用 `global-jr setup` 预览，核对 `bin`、配置目标和 `status`。确认后运行 `global-jr setup --apply`，再打开读取了新环境的终端，用 `notes --help` 验证。
3. 要撤销路径设置，保持相同的 `JR_HOME` 和配置目标，运行 `global-jr setup --remove`。它只移除匹配的受管设置，保留其他配置和命令链接。`--apply` 和 `--remove` 互斥。

### 从旧版成对链接升级

旧版的 `link jr` 会同时创建 `jr` 和 `global-jr`。如果用过这种方式，先备好新版 `just-run.min.mjs` 和发行清单。保持原来的 `JR_HOME`，在没有同名函数的 PowerShell 会话中按以下顺序升级：

1. **升级前**，用旧版 `global-jr unlink jr` 一次撤销两个受管链接。若撤销失败，或 `JR_HOME/bin` 中仍有同名文件，先停下核对文件来源，不要覆盖或删除冲突文件。
2. 在新版文件所在目录设 `$env:JR_INVOKED_AS = 'global-jr'`。原发行地址已提供符合版本约束的新版时，运行 `node ./just-run.min.mjs update just-run`。要更换发行地址，先确认旧绑定名和新清单，再依次执行 `node ./just-run.min.mjs remove just-run` 和 `node ./just-run.min.mjs use ./feed/jr.yaml`。这里的 `just-run` 是全局清单中的依赖名。
3. 确认已切换到导出两个入口的版本，按需分别执行 `node ./just-run.min.mjs link jr` 和 `node ./just-run.min.mjs link global-jr`。清除会话设置（`$env:JR_INVOKED_AS = $null`）后用对应命令的 `--help` 验证。以后 `unlink` 只撤销指定的链接。

### 选择路径配置

`global-jr setup` 默认只预览。`--apply` 在需要时创建 `bin` 目录并持久化用户配置；重复应用不会重复添加。区分三项结果：

- `link` 创建启动文件；`setup` 的 `status` 描述持久设置，如 `added`（本次添加）或 `present`（已存在）。
- `link`、`unlink` 和 `setup` 的 `inPath` 只检查本次 JR 进程继承的 PATH 是否包含 `bin`。它不证明配置已持久化、链接存在或命令没有被遮蔽。
- Windows 上修改用户 PATH 不会更新已启动的终端。若已添加但 `inPath` 仍为 `false`，从已刷新环境的桌面重新启动终端程序，不只是在原窗口新开标签页。用 `Get-Command notes` 核对实际命中的是链接，再试 `notes --help`。

按平台选择持久设置的位置：

- **Windows**：默认更新当前用户的 PATH，用 `JR_MANAGED_BIN` 标记由 `jr` 添加的目录。原本就有的路径不由 `jr` 接管。
- **POSIX shell**：默认写入 `~/.profile` 的受管区块。若 shell 读取其他启动文件，用 `--profile <文件>` 指定，例如先执行 `global-jr setup --profile ~/.zprofile`，确认后执行 `global-jr setup --profile ~/.zprofile --apply`，撤销时用 `global-jr setup --profile ~/.zprofile --remove`。在 Windows 显式指定 `--profile` 也会选择 shell 文件。

临时设置 `JR_HOME` 只会改变命令目录等数据路径，**不会隔离用户 PATH 或默认启动文件**。仅试用时可按[临时会话示例](#临时使用两个命令)操作。

## 安装与选版

下表适用于 JR 发行清单。由 pnpm 管理的包见[直接使用源码和包](#直接使用源码和包)。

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

只有源码时，先[构建 JR 并生成发行清单](development.md#独立构建-just-run)。已有 `just-run.min.mjs` 和受信的 JR 发行清单时，在单文件所在目录新开 PowerShell 会话。下面假设清单位于 `./feed/jr.yaml`，将启用该版本并分别创建两个命令链接。逐条执行，失败时先解决报错：

```powershell
$env:JR_INVOKED_AS = 'global-jr'
node ./just-run.min.mjs use ./feed/jr.yaml
node ./just-run.min.mjs link jr
node ./just-run.min.mjs link global-jr
node ./just-run.min.mjs setup
$env:JR_INVOKED_AS = $null
```

`setup` 仅预览，按[路径配置](#选择路径配置)决定是否加入 PATH。用新终端执行 `global-jr check` 和 `jr --help` 确认。撤销链接见[管理独立命令](#管理独立命令)。
