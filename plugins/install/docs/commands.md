# 安装 JR 与管理命令链接

下文用 `global-jr use` 将发行版接入全局项目，`link` 为单个命令生成启动文件，`setup` 管理用户 PATH。每一步单独核对目标和授权。

只在当前终端试用，定义[会话函数](../../launcher/README.md#临时使用两个命令)即可。只需装到指定目录，见[目录安装与升级](../../delivery/docs/directory.md)。已全局接入工具，直接看[管理独立命令](#管理独立命令)。

需要同一条 `jr` 按项目锁选版，或保留旧安装只换终端默认版，用[独立受管入口](../../launcher/docs/managed.md)。下方为发行版创建的 `jr`、`global-jr` 链接直达制品，不会自动接到受管入口。

## 全局启用 JR

先准备 Node.js 24.18+，确认 `JR_HOME`（默认 `~/.jr`）。如果要换版，先备份全局项目，逐一核对[具名实例的状态兼容性和回退条件](../../service/docs/operations/recovery.md#升级和回退)。

1. **准备发行源**。用受信来源的同版 `SHA256SUMS.txt` 核对 `just-run-<版本>.zip` 的 SHA-256，解压到新目录 `feed/`。保留并排的 `jr.yaml` 和版本目录供恢复或更新。也可[自行构建和发布](../../../docs/development/build.md#独立构建-just-run)。
2. **准备启动文件**。从 `feed/` 的上一级[定义会话函数](../../launcher/README.md#临时使用两个命令)，把入口路径改成 `feed/<版本>/just-run.min.mjs`，替换实际版本号。也可用已安装的同版入口。
3. **核对现状**。用 `global-jr check` 核对 `entry`，用 `global-jr deps` 查全局绑定。已有 JR 时按[同源换版](releases.md#持久切换)或[更换发行源](releases.md#更换发行源)操作；若两个命令由同一次链接管理，先看[成对链接升级](#从旧版成对链接升级)。

**首次启用**时，在 `feed/` 上一级逐条执行。`use` 写入全局声明和锁。要传发行清单文件，不是目录，也不是[目录安装](../../delivery/docs/directory.md#选择安装来源)的 `manifest.json`。

```sh
global-jr use ./feed/jr.yaml
global-jr deps just-run
```

确认来源、版本和 `directory`，检查 `entries` 中有 `jr` 和 `global-jr`。到这里已全局启用。若要用[具名实例](../../service/docs/operations/instances.md#第一次启动)，还须确认只有这一份 JR 提供 `global-jr`。

要在新终端直接输入命令名，分别为需要的命令创建链接，再预览 PATH 设置。逐条核对，遇到同名文件先停下，不要覆盖：

```sh
global-jr link jr
global-jr link global-jr
global-jr setup
```

若需要持久修改 PATH，先[核对配置](#选择路径配置)再应用。打开**没有会话函数的新终端**，保持相同的 `JR_HOME`。只验证已链接的命令：在项目外运行 `jr check`，或在任意目录运行 `global-jr check`。

`entry` 应指向前面查到的 `directory` 内的启动文件。若仍指向原目录，先检查实际命中的命令，不能用临时函数的结果代替链接验证。

## 管理独立命令

以[全局接入的笔记工具](../../../docs/composition/tools.md#调用全局工具)为例。用 `global-jr deps notebook` 核对来源，`notebook` 是依赖别名，`notes` 是公开命令名。已有同名文件时，先查[旧链接的归属](#重建旧链接)。

1. 获准后执行 `global-jr link notes`。核对 `names` 和 `file`，后者是 `JR_HOME/bin` 下的启动文件。
2. 把返回的绝对路径赋给 `file`，换到另一个受信目录。在 Bash 运行 `"$file" count "Quick start"`，PowerShell 用 `& $file count 'Quick start'`。
3. 对照 `global-jr exec --from notebook -- notes count "Quick start"`。即使当前项目也有 `exec`，两次都应输出 `11`。PowerShell 会话函数中用 `'--'`。
4. 想直接输入 `notes` 时，按需[配置 PATH](#选择路径配置)。在新终端确认 `notes` 命中该文件，再用 `notes --help` 核对帮助。

**源码和 pnpm 包**的短命令默认固定创建时的 JR 全局入口，也可显式[跟随默认版](#让短命令跟随默认版)。两者都用链接所在的 `JR_HOME` 按别名分派，保留调用者的工作目录和参数。
换用其他 `JR_HOME` 或 PATH 中的 JR 不会改变这个文件的指向。保留原入口和依赖。全局清单自定义了命令时，不能为这两类来源建链。

**发行版**的链接直接启动制品，无需 JR 分派入口。同一发行依赖换版时，若新版仍提供已链接的命令，JR 会[更新直链](#换版时找不到命令)；若不再提供，则撤销受管链接。

定向接入或更新保留无关链接。另一工具接手同名命令时不继承旧链接，核对后重新 `link`。
用 [`switch-source` 换源](releases.md#更换发行源)时，逐条核对将改指或撤下的直链，再一次确认整份变更。新增导出仍须另行部署。

只撤链接用 `global-jr unlink notes`，保留绑定，仍可按别名调用。要移除整个工具，用 [`global-jr remove notebook`](dependencies.md#移除依赖与处理失败)。
若 `link` 或 `unlink` 报“无法独占全局安装环境”，按[写入冲突](dependencies.md#同一全局环境的写入冲突)处理。

### 换版时找不到命令

全局发行依赖换版或换源时，JR 先撤下需要替换的旧直链，保存全局声明和锁的变更后才创建新直链。这期间命令可能短暂缺失，PATH 也可能命中其他同名命令。已启动的进程不会因此切到新版。

先等更新结束，不要抢先 `link`。若 `global-jr` 本身也在换版，保持原 `JR_HOME`，用独立于该链接的已核验入口[定义会话函数](../../launcher/README.md#临时使用两个命令)。

- 更新成功后，用 `global-jr deps <别名>` 核对来源、版本和 `entries`，再[检查实际命中的文件](#选择路径配置)。仅当仍提供该命令、目标路径空缺且获准建链时，才用 `global-jr link <命令名>` 补建。
- 更新失败或中断时，先[核对恢复结果](dependencies.md#移除依赖与处理失败)。遇到同名文件，先[查明归属](#重建旧链接)，不要覆盖或试跑。

### 让短命令跟随默认版

仅用于新建源码或包链接。准备[受管部署](../../launcher/docs/managed.md#找到部署)，使用支持跟随的本版普通包作为建链宿主。核实当前 `JR_HOME` 的全局绑定，确认没有自定义全局命令或同名文件。获准后**二选一**，`deploy` 是部署的绝对路径：

| 目的 | 创建命令 | 链接启动谁 |
| --- | --- | --- |
| 固定 | `"$deploy/bin/global-jr" link notes` | 创建时选中的普通包的 `bin/global-jr.js` |
| 跟随 | `"$deploy/bin/global-jr" --jr-follow link notes` | 本部署的 `bin/global-jr`，调用时再读默认版 |

跟随时固定的是稳定入口的绝对路径，不是 `check` 返回的实际宿主路径。`--jr-follow` 放在 `link` 前。项目外使用受管 `jr` 建链也按全局分派；在锁定另一版的项目中运行新链接，仍应得到[全局工具的结果](#管理独立命令)。

只读核对当前 Home：将 `status` 返回的 `pointer.id` 赋给 `id`，预览切换到当前默认版：

```bash
"$deploy/bin/jr-admin" switch "$id"
```

在 `homes[].links` 中按 `file` 查 `status`：`following` 跟随本部署，`fixed` 保留记录的入口，`direct` 直达制品，`unknown` 需另查。这项检查不能证明文件归属。

例如旧链接使用 `project run`，或指向普通包的 `bin/jr.js`，即使显示 `fixed` 也要查 `dispatch`。分派不明时不要试跑，先[核实旧链接归属](#重建旧链接)。默认切换不会迁移它。

### 从请求或 Node 宿主管理链接

请求用 Manager 的[全局链接动作](../../manager/README.md#指定写入目标)。直接调用 [Install](../README.md#从-node-管理依赖) 时，`link`、`unlink` 都省略使用方清单。新建源码或包链接还要传 `launcherEntry`：Node 能直接运行、能全局分派 `exec` 的文件绝对路径。

已全局接入笔记工具、尚未建链时，在能导入 `@just-run/install` 的项目中把下例保存为 `link.mjs`。获准建链后运行 `node link.mjs "<entry>"`。

- 固定：用目标[普通包](../../../docs/composition/tools.md#使用项目安装的-jr)的 `global-jr check` 返回的 `entry` 替换 `<entry>`，不要用该包的 `bin/jr.js`。
- 跟随：改传已核验的 `"$deploy/bin/global-jr"`。

```js
import { manageDependencies } from "@just-run/install";

const { file } = await manageDependencies("link", { target: "notes" }, { launcherEntry: process.argv[2] });
console.log(file);
```

按[上例](#管理独立命令)核对输出路径和执行结果。Install 检查路径和文件可读性，按原路径固定入口；能否全局分派由调用方保证。缺少可用入口时，改用目标安装的 `global-jr link notes`。

### 重建旧链接

升级 JR 或更新同一来源的工具不会替换源码或包链接中固定的入口。旧链接可能仍用 `project run`，或在项目中误调本地 `exec`。**无需运行旧文件来判断归属**。

1. 确认 `JR_HOME`，备份 `bin` 下的原文件，用已核验的 `global-jr` 核对该 Home 的原绑定和来源。
2. 获准后用 `global-jr unlink notes` 撤销。即使原宿主或源码已移走、包已撤下命令，只要归属可证就能撤销。
3. 仅当撤销成功、工具仍提供该命令且需要重建时，选择[固定或跟随](#让短命令跟随默认版)并[验证新链接](#管理独立命令)。撤销和重建是两次操作，重建失败不会自动恢复旧链接。

`unlink` 只处理 `JR_HOME/bin` 普通目录下的普通文件。撤销前文件被替换或证据不足时，命令报错并保留文件。除完整匹配对应平台的启动脚本外，还要核对：

- **源码和包**：脚本记录的原入口、别名和来源，以及全局清单里的原绑定。旧版 `project run` 或缺 `JR_CLI` 的脚本也按原模板比对。
- **发行版**：原绑定、锁、来源和导出对应的制品路径。目录源迁址时还要核对缓存修订。

**源码或包的原绑定丢失或被换成另一来源时**，旧脚本仍按别名分派。脚本完整匹配时，JR 会拒绝接入或更新同别名的其他来源，即使它暂时没有导出该命令。仍可移除错误绑定或接入无关工具。仅有 JR 标记的外来文件不作为归属证据。

从可信记录核实原别名和来源，获准后恢复同一绑定。例如，在上例源码目录的上一级重新执行 `global-jr add ./command-tree`。恢复绑定不会重写脚本。

核对绑定和完整脚本，吻合后才重试 `global-jr unlink notes`。来源不同、正文被改或证据仍缺失时，保留现场，不要强删或覆盖。

## 选择路径配置

`setup` 由 Manager 提供，与 `link` 分开操作。**临时设置 `JR_HOME` 不会隔离用户 PATH 或默认启动文件**。试验配置时显式选临时 `--profile`；仅试用命令可用[会话函数](../../launcher/README.md#临时使用两个命令)。

先运行 `global-jr setup`，核对命令目录 `bin`、配置目标和 `status`。默认只预览，`available` 表示可添加，`present` 表示已存在。

- 确认后执行 `global-jr setup --apply`，按需创建 `bin` 并持久配置 PATH。`added` 表示本次添加。
- 撤销时保持同一 `JR_HOME` 和配置目标，用 `global-jr setup --remove`。只撤销受管设置，保留链接和其他配置。`removed` 表示已撤销，`unmanaged` 表示没有匹配的受管设置。
- `--apply` 和 `--remove` 互斥。请求中的 `setup` 动作也默认预览，用 `profile` 选文件，传 `apply: true` 或 `remove: true` 应用或撤销。成功返回配置结果，失败抛错。

**POSIX shell** 默认写入 `~/.profile` 的受管区块。若终端读取其他文件，每次都用 `--profile` 指定同一个文件。父目录须已存在，已有文件须为 UTF-8 普通文件，且无其他硬链接。

| 操作 | 命令 |
| --- | --- |
| 只读预览 | `global-jr setup --profile ~/.zprofile` |
| 确认后应用 | `global-jr setup --profile ~/.zprofile --apply` |
| 需要撤销时 | `global-jr setup --profile ~/.zprofile --remove` |

**Windows** 默认更新用户 PATH，用 `JR_MANAGED_BIN` 标记 JR 新增的目录，保留原有路径。显式指定 `--profile` 则改用 Git Bash 等读取的 shell 文件。

`link`、`unlink` 和 `setup` 的 `inPath` 只表示当前进程的 PATH 是否包含 `bin`。持久设置生效后仍须检查实际命中的命令。

在 Bash 用 `command -v notes`。Windows 上从已刷新环境的桌面重启终端程序，再用 `Get-Command notes` 核对。

## 从旧版成对链接升级

**仅当当前安装的入口明确把两个链接成对管理时**才执行以下步骤。本版 `unlink` 每次只撤销指定的受管链接。

先备份 `JR_HOME`，备好已核验的新版 `just-run.min.mjs` 和发行清单。保持原来的 `JR_HOME`，在没有同名函数的 PowerShell 会话中按顺序操作：

1. **升级前**，用支持成对撤销的旧入口执行 `global-jr unlink jr`。若撤销失败，或 `JR_HOME/bin` 中仍有同名文件，先停下核对来源，不要覆盖或删除冲突文件。
2. 进入新版文件所在目录，设 `$env:JR_INVOKED_AS = 'global-jr'`。运行 `node ./just-run.min.mjs check` 核对入口。将下例的 `engine` 换成实际全局别名，**只选一种**：
   - 按名称绑定且原约束不含目标版：确认可以固定版本后，运行 `node ./just-run.min.mjs use engine@0.3.0`（以 0.3.0 为例）。
   - 原发行源按现有声明会选中目标版：运行 `node ./just-run.min.mjs update engine`。
   - 已指定发行源，要为同一别名改绑另一份清单：按[更换发行源](releases.md#更换发行源)准备、预览和确认。已撤下的成对链接需要在第 4 步分别创建。
3. 用 `node ./just-run.min.mjs deps engine` 核对发行名 `just-run`、版本、目录和两个入口。
4. 按需执行 `node ./just-run.min.mjs link jr` 和 `node ./just-run.min.mjs link global-jr`。
5. 关闭临时会话，在[新终端核对实际入口](#全局启用-jr)。只有 `jr` 时在项目外检查。
