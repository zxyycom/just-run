# 安装 JR 与管理命令链接

先区分三个结果：`use` 把发行版接入全局项目，`link` 为一个命令生成启动文件，`setup` 管理用户 PATH。每一步单独核对目标和授权。

只在当前终端试用，定义[会话函数](../../launcher/README.md#临时使用两个命令)即可。只需装到指定目录，见[目录安装与升级](../../delivery/docs/directory.md)。已全局接入工具，直接看[管理独立命令](#管理独立命令)。

## 全局启用 JR

先准备 Node.js 24.18+，确认 `JR_HOME`（默认 `~/.jr`）。如果要换版，先备份全局项目，逐一核对[具名实例的状态兼容性和回退条件](../../service/docs/operations/recovery.md#升级和回退)。

1. **准备发行源**。用受信来源的同版 `SHA256SUMS.txt` 核对 `just-run-<版本>.zip` 的 SHA-256，解压到新目录 `feed/`。保留并排的 `jr.yaml` 和版本目录供恢复或更新。也可[自行构建和发布](../../../docs/development/build.md#独立构建-just-run)。
2. **准备启动文件**。从 `feed/` 的上一级[定义会话函数](../../launcher/README.md#临时使用两个命令)，把入口路径改成 `feed/<版本>/just-run.min.mjs`，替换实际版本号。也可用已安装的同版入口。
3. **核对现状**。用 `global-jr check` 核对 `entry`，用 `global-jr deps` 查全局绑定。已有 JR 时按[持久切换](releases.md#持久切换)操作；若两个命令由同一次链接管理，先看[成对链接升级](#从旧版成对链接升级)。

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

例如，在默认全局环境[接入笔记工具](dependencies.md#直接使用源码和包)后，用 `global-jr deps notebook` 确认提供方和命令名 `notes`。要直接输入 `notes`：

1. 执行 `global-jr link notes`。参数是**全局公开命令名**，不是依赖别名。核对返回的 `names` 和 `file`；后者指向 `JR_HOME/bin` 中的启动文件。
2. 若命令目录还不在 PATH，按[路径配置](#选择路径配置)预览、应用。在新终端确认 `notes` 命中了该文件，再用 `notes --help` 验证。
3. 只撤销这个链接用 `global-jr unlink notes`，工具仍可通过 `global-jr notes` 调用。与管理命令重名时，用 [`exec --from` 点名调用](../../../docs/composition/tools.md#调用全局工具)，不必创建链接。

源码或 pnpm 包的链接通过创建时选定的 JR 入口分派，须保留该文件和依赖。全局清单自定义了命令环境时，不能为这两类来源创建链接。发行版链接直接指向制品，不受此限制。

定向接入或更新保留无关链接。同一发行依赖换版，仍归它的受管命令会跟随切换；不再提供的命令会撤销链接。另一工具接手同名命令时，不会继承旧链接，核对后重新 `link`。

### 从请求或 Node 宿主管理链接

- **随版管理动作**：绑定[管理动作](../../manager/README.md#选择入口)，给 `link` 或 `unlink` 传 `{target: notes}`，不能传 `in`。返回 `file`、`names` 和 `inPath` 等字段；失败抛错。需要 JR 启动入口时，用动作提供方的安装版。
- **直接调用源码**：从 `@just-run/install` 导入 [`manageDependencies`](../README.md#从-node-管理依赖)。创建源码或包链接时，把 `launcherEntry` 设为 JR 启动文件的绝对路径：

  ```js
  await manageDependencies("link", { target: "notes" }, { launcherEntry });
  ```

### 重建旧链接

升级后若 `global-jr notes` 仍能用，直接运行 `notes` 却提示不认识旧命令，先确认命中的是 `JR_HOME/bin` 下的旧受管链接。

用 `global-jr unlink notes` 撤销，成功后再用 `global-jr link notes` 重建。若文件不受 JR 管理或撤销失败，停下核对来源，不要覆盖。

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
2. 进入新版文件所在目录，设 `$env:JR_INVOKED_AS = 'global-jr'`。运行 `node ./just-run.min.mjs check` 核对入口。以下 `just-run` 换成全局清单中的实际依赖别名，**只选一种**：
   - 按名称绑定且原约束不含目标版：确认可以固定版本后，运行 `node ./just-run.min.mjs use just-run@0.3.0`（以 0.3.0 为例）。
   - 原发行源按现有声明会选中目标版：运行 `node ./just-run.min.mjs update just-run`。
   - 需要改绑另一份发行清单：把已核对的新清单绝对路径存入 `$feed`，确认可以移除并能恢复原绑定。
     依次执行 `node ./just-run.min.mjs remove just-run` 和 `node ./just-run.min.mjs use "$feed"`。
3. 用 `node ./just-run.min.mjs deps just-run` 核对版本、目录和两个入口。换源后用新别名。
4. 按需执行 `node ./just-run.min.mjs link jr` 和 `node ./just-run.min.mjs link global-jr`。
5. 关闭临时会话，在[新终端核对实际入口](#全局启用-jr)。只有 `jr` 时在项目外检查。
