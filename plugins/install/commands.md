# 安装 JR 与管理命令链接

只在当前终端试用，定义[会话函数](../../docs/installation/start.md#临时使用两个命令)即可。要在新终端直接输入 `jr` 或 `global-jr`，按下节启用并链接。要直接输入已接入工具的命令名，见[管理独立命令](#管理独立命令)。

## 构建并安装 jr

已有全局绑定时，先用 `global-jr deps` 核对别名和版本。若旧版 `link jr` 一次创建了两个链接，按[成对链接升级](#从旧版成对链接升级)操作。其他发行绑定见[持久切换](releases.md#持久切换)。

首次全局启用：

1. **准备发行源**。解压已核验的 `just-run-<版本>.zip` 到 `./feed`，保留并排的 `jr.yaml` 和版本目录供恢复或更新。也可[自行构建](../../docs/development/build.md#独立构建-just-run)。[安装目录](../delivery/directory.md#选择安装来源)的 `manifest.json` 不能代替发行清单。
2. **准备入口**。在 `feed/` 上一级[定义会话函数](../../docs/installation/start.md#临时使用两个命令)，把入口路径改成 `feed/<版本>/just-run.min.mjs`，替换实际版本号。也可用已安装的同版入口。运行 `global-jr check` 核对路径。
3. **启用并核对**。在 `feed/` 上一级执行以下命令。`use` 会修改全局声明和锁。

```sh
global-jr use ./feed/jr.yaml
global-jr deps just-run
```

确认版本符合预期并列出 `jr`、`global-jr` 两个入口后，为需要的命令分别创建链接，再预览 PATH 设置：

```sh
global-jr link jr
global-jr link global-jr
global-jr setup
```

最后一条 `setup` 仅预览。要持久修改 PATH，先[核对配置](#选择路径配置)，再执行 `global-jr setup --apply`。

打开**没有会话函数的新终端**，保持相同的 `JR_HOME`。只验证已链接的命令：在项目外运行 `jr check`，或在任意目录运行 `global-jr check`。
`entry` 应指向 `global-jr deps just-run` 返回的 `directory` 内的入口。

## 管理独立命令

全局启用工具后，可用 [`global-jr notes`](../../docs/installation/start.md#调用全局工具) 调用 `notes`。要直接输入 `notes`，按以下步骤设置：

1. 按命令名运行 `global-jr link notes`。返回的 `file` 是 `JR_HOME/bin` 中的启动文件。运行 `global-jr unlink notes` 只撤销该链接，项目仍可通过 `global-jr notes` 调用。
2. 若命令目录还不在 PATH，按[路径配置](#选择路径配置)预览、应用。打开新终端，用 `notes --help` 验证。

源码或 pnpm 包的链接依赖 JR 启动入口，请保留入口及其依赖。直接指向发行制品的链接使用制品自身的入口。

工具与全局管理命令重名时，可直接用 [`global-jr exec --from <别名> -- <命令名>`](../../docs/installation/start.md#调用全局工具)，无需创建链接。

全局定向接入或更新会保留无关链接。命令由另一项目接手时，JR 撤销原链接；为新命令运行 `link`。

如果全局清单自定义了命令环境，`link` 会拒绝为源码或 pnpm 包创建链接；请使用该环境公开的命令。直接指向发行制品的链接不受此限制。

### 从请求或 Node 宿主管理链接

- **随版管理动作**：绑定[管理动作](../manager/README.md#选择入口)，给 `link` 或 `unlink` 传 `{target: notes}`。只接受全局公开命令名，返回 `file`、`names` 和 `inPath` 等字段；失败抛异常。需要 JR 启动入口时，用动作提供方的安装版。
- **直接调用源码**：从 `@just-run/install` 导入 `manageDependencies`，把 `launcherEntry` 设为 JR 启动文件的绝对路径：

  ```js
  await manageDependencies("link", { target: "notes" }, { launcherEntry });
  ```

### 重建旧链接

升级后若 `global-jr notes` 仍能用，直接运行 `notes` 却提示不认识旧命令，先确认命中的是 `JR_HOME/bin` 下的旧受管链接。

用 `global-jr unlink notes` 撤销，成功后再用 `global-jr link notes` 重建。若文件不受 JR 管理或撤销失败，停下核对来源，不要覆盖。

## 选择路径配置

先运行 `global-jr setup`，核对命令目录 `bin`、配置目标和 `status`。命令链接和 PATH 分开管理：

- `link` 创建启动文件。`setup --apply` 按需创建 `bin` 并持久配置 PATH，`added` 表示本次添加，`present` 表示已存在。
- 在相同的 `JR_HOME` 下对原配置目标执行 `global-jr setup --remove`，只撤销受管设置，保留链接和其他配置。`--apply` 和 `--remove` 互斥。
- 请求中的 `setup` 动作也默认预览，用 `profile` 选文件，传 `apply: true` 或 `remove: true` 应用或撤销。成功返回配置结果，失败抛异常。

**POSIX shell** 默认写入 `~/.profile` 的受管区块。若终端读取其他文件，每次都用 `--profile` 指定同一个文件。例如：

| 操作 | 命令 |
| --- | --- |
| 只读预览 | `global-jr setup --profile ~/.zprofile` |
| 确认后应用 | `global-jr setup --profile ~/.zprofile --apply` |
| 需要撤销时 | `global-jr setup --profile ~/.zprofile --remove` |

**Windows** 默认更新用户 PATH，用 `JR_MANAGED_BIN` 标记 JR 新增的目录，保留原有路径。显式指定 `--profile` 则改用 shell 文件。

`link`、`unlink` 和 `setup` 的 `inPath` 只表示当前进程的 PATH 是否包含 `bin`。持久设置生效后仍须检查实际命中的命令。Windows 上从已刷新环境的桌面重启终端程序，再用 `Get-Command notes` 核对。

临时设置 `JR_HOME` 只会改变命令目录等数据路径，**不会隔离用户 PATH 或默认启动文件**。验证 `setup` 时显式选用临时 `profile` 文件；仅试用命令可用[临时会话函数](../../docs/installation/start.md#临时使用两个命令)。

## 从旧版成对链接升级

先备份 `JR_HOME`，备好已核验的新版 `just-run.min.mjs` 和发行清单。保持原来的 `JR_HOME`，在没有同名函数的 PowerShell 会话中按以下顺序升级：

1. **升级前**，用旧版 `global-jr unlink jr` 一次撤销两个受管链接。若撤销失败，或 `JR_HOME/bin` 中仍有同名文件，先停下核对文件来源，不要覆盖或删除冲突文件。
2. 进入新版文件所在目录，设 `$env:JR_INVOKED_AS = 'global-jr'`。按来源选择一种方式，`just-run` 换成全局清单中的实际依赖名：
   - 按名称绑定且原约束不含目标版：确认可以固定版本后，运行 `node ./just-run.min.mjs use just-run@0.3.0`（以 0.3.0 为例）。
   - 原发行源按现有声明会选中目标版：运行 `node ./just-run.min.mjs update just-run`。
   - 需要换源：先核对新清单路径，再依次执行 `node ./just-run.min.mjs remove just-run` 和 `node ./just-run.min.mjs use ./feed/jr.yaml`。
3. 用 `node ./just-run.min.mjs deps just-run` 核对版本和两个入口。换源后用新别名。
4. 按需执行 `node ./just-run.min.mjs link jr` 和 `node ./just-run.min.mjs link global-jr`。
5. 关闭临时会话，在新终端用已链接的命令运行 `check` 核对入口路径。只有 `jr` 时在项目外检查。以后 `unlink` 只撤销指定链接。
