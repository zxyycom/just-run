# 安装 JR 与管理命令链接

临时试用可用[会话函数](start.md#临时使用两个命令)。要让新终端也能直接运行命令，先全局启用项目，再为每个公开命令创建链接，最后检查 PATH。

## 构建并安装 jr

如果旧版曾一次创建两个链接，先按[成对链接升级](#从旧版成对链接升级)操作。只有源码时，先[构建 JR 并生成发行清单](../development/guide.md#独立构建-just-run)。已有 `just-run.min.mjs` 和受信的 JR 发行清单时，在单文件所在目录新开 PowerShell 会话。下面假设清单位于 `./feed/jr.yaml`，将启用该版本并分别创建两个命令链接。逐条执行，失败时先解决报错：

```powershell
$env:JR_INVOKED_AS = 'global-jr'
node ./just-run.min.mjs use ./feed/jr.yaml
node ./just-run.min.mjs link jr
node ./just-run.min.mjs link global-jr
node ./just-run.min.mjs setup
$env:JR_INVOKED_AS = $null
```

`setup` 仅预览，按[路径配置](#选择路径配置)决定是否加入 PATH。若需应用，可在清除会话设置前执行 `node ./just-run.min.mjs setup --apply`。用新终端执行 `global-jr check` 和 `jr --help` 确认。撤销链接见[管理独立命令](#管理独立命令)。

## 管理独立命令

全局启用提供 `notes` 的项目后就能用 [`global-jr notes`](start.md#调用全局工具)。要直接输入 `notes`，还需创建链接并让终端能找到它。源码或 pnpm 包的链接指向 JR 的启动入口；请保留该入口及其依赖。用随版动作创建此类链接时，启动入口来自动作提供方的安装版。

1. 全局接入后按命令名运行 `global-jr link notes`。返回的 `file` 是 `JR_HOME/bin` 中的启动文件。运行 `global-jr unlink notes` 只撤销该链接，项目仍可通过 `global-jr notes` 调用。
2. 若命令目录还不在 PATH，先用 `global-jr setup` 预览，核对 `bin`、配置目标和 `status`。确认后运行 `global-jr setup --apply`，再打开读取了新环境的终端，用 `notes --help` 验证。
3. 要撤销路径设置，保持相同的 `JR_HOME` 和配置目标，运行 `global-jr setup --remove`。它只移除匹配的受管设置，保留其他配置和命令链接。`--apply` 和 `--remove` 互斥。

全局定向接入或更新会保留无关链接。命令由另一项目接手时，JR 撤销原链接；为新命令运行 `link`。

如果全局清单自定义了命令环境，源码或 pnpm 包的链接无法保证走到 JR 默认分派，`link` 会拒绝创建；请继续用该环境公开的命令。直接指向发行制品的链接不受此限制。

在请求中用[随版管理动作](../../plugins/README.md#组合随版工具动作)操作时，给 `link` 或 `unlink` 传 `{target: notes}`。链接动作只接受全局公开命令名，返回 `file`、`names` 和 `inPath` 等字段；失败抛异常。

## 选择路径配置

`global-jr setup` 默认只读预览，先检查 `bin` 与持久设置是否冲突。`--apply` 在需要时创建 `bin` 目录并持久化用户配置；重复应用不会重复添加。动作 `setup` 同样默认预览，以 `profile` 选择配置文件，以 `apply: true` 或 `remove: true` 应用或撤销，成功返回配置结果，失败抛异常。区分三项结果：

- `link` 创建启动文件；`setup` 的 `status` 描述持久设置，如 `added`（本次添加）或 `present`（已存在）。
- `link`、`unlink` 和 `setup` 的 `inPath` 只检查本次 JR 进程继承的 PATH 是否包含 `bin`。它不证明配置已持久化、链接存在或命令没有被遮蔽。
- Windows 上修改用户 PATH 不会更新已启动的终端。若已添加但 `inPath` 仍为 `false`，从已刷新环境的桌面重新启动终端程序，不只是在原窗口新开标签页。用 `Get-Command notes` 核对实际命中的是链接，再试 `notes --help`。

按平台选择持久设置的位置：

- **Windows**：默认更新当前用户的 PATH，用 `JR_MANAGED_BIN` 标记由 `jr` 添加的目录。原本就有的路径不由 `jr` 接管。
- **POSIX shell**：默认写入 `~/.profile` 的受管区块。若 shell 读取其他启动文件，用 `--profile <文件>` 指定，例如先执行 `global-jr setup --profile ~/.zprofile`，确认后执行 `global-jr setup --profile ~/.zprofile --apply`，撤销时用 `global-jr setup --profile ~/.zprofile --remove`。在 Windows 显式指定 `--profile` 也会选择 shell 文件。

临时设置 `JR_HOME` 只会改变命令目录等数据路径，**不会隔离用户 PATH 或默认启动文件**。验证 `setup` 时显式选用临时 `profile` 文件；仅试用命令可用[临时会话函数](start.md#临时使用两个命令)。

## 从旧版成对链接升级

旧版的 `link jr` 会同时创建 `jr` 和 `global-jr`。如果用过这种方式，先备好新版 `just-run.min.mjs` 和发行清单。保持原来的 `JR_HOME`，在没有同名函数的 PowerShell 会话中按以下顺序升级：

1. **升级前**，用旧版 `global-jr unlink jr` 一次撤销两个受管链接。若撤销失败，或 `JR_HOME/bin` 中仍有同名文件，先停下核对文件来源，不要覆盖或删除冲突文件。
2. 在新版文件所在目录设 `$env:JR_INVOKED_AS = 'global-jr'`。原发行地址已提供符合版本约束的新版时，运行 `node ./just-run.min.mjs update just-run`。要更换发行地址，先确认旧绑定名和新清单，再依次执行 `node ./just-run.min.mjs remove just-run` 和 `node ./just-run.min.mjs use ./feed/jr.yaml`。这里的 `just-run` 是全局清单中的依赖名。
3. 确认已切换到导出两个入口的版本，按需分别执行 `node ./just-run.min.mjs link jr` 和 `node ./just-run.min.mjs link global-jr`。清除会话设置（`$env:JR_INVOKED_AS = $null`）后用对应命令的 `--help` 验证。以后 `unlink` 只撤销指定的链接。
