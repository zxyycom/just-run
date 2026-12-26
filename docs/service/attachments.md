# 从空实例接入项目

管理员在[已运行的受信实例](instances.md#第一次启动)上选择[项目声明的服务入口](../projects/manifest.md#声明服务入口)。先用 `preview-attach` 核对将开放的动作和规则，核准修订后用 `attach` 启用。

- [用自己的项目接入或换版](#选择实现与换版) · [退出接入](#退出接入)
- 动作已启用，只需加规则：[订阅和上报](../hosting/events.md#订阅和上报)。逐个配置动作或使用 `catalog` 换版：[激活项目动作](../hosting/management.md#激活项目动作)。

## 接入监测项目试跑余额提醒

在自己的[独立空实例](instances.md#第一次启动)上用 PowerShell 7.4+ 操作。要继续试[从请求上报](../hosting/events.md#从请求上报)，可在启动前[配置受限身份](instances.md#管理输入和受限上报)。

[前台计数服务](../hosting/batches.md#本机示例)的示例配置未开启接入权限，即使探活显示 `admin: true` 也不能接入。

下例用 `default`。使用其他具名实例时，每条服务和批次命令都加同一个 `--instance 名称`，包括最后的关停命令。

### 复制并预览

在空工作目录运行 `global-jr service health --connect-only`，确认 `instance` 与启动时一致、`admin: true`。以下从完整发行版复制整个[监测项目](../../examples/monitor/jr.yaml)，服务和终端在同一台机器上：

```powershell
$readme = (global-jr check | ConvertFrom-Json).readme
if (-not $readme) { throw '请使用同版完整发行资料' }
$root = Split-Path -LiteralPath $readme
Copy-Item -LiteralPath (Join-Path $root 'examples/monitor') -Destination . -Recurse
$target = @{manifest = (Resolve-Path ./monitor/jr.yaml).Path}
```

默认用 `watch` 自动提醒。**若只想手动查余额**，现在执行 `$target.entry = 'manual'`。然后预览：

```powershell
$plan = $target | ConvertTo-Json | global-jr service manage preview-attach --file - | ConvertFrom-Json -AsHashtable
if (-not $plan.preview.revision) { throw '预览失败，请先核对项目路径和服务权限' }
$plan.preview | ConvertTo-Json -Depth 8
```

核对 `preview.manifest` 指向刚复制的清单（绝对路径），`removed` 为空。按选定的 `entry` 核对：

- `watch`：`actions` 只有 `check` 和 `notify`。`rules` 只有 `low`，对象为 `demo`，来源为 `balance`，低于 20 触发，恢复到 30 后重置。
- `manual`：只有 `check`，`rules` 为空。

预览中的 `rules` 不含请求正文。选择 `watch` 时，打开 `monitor/jr.yaml` 核对 `exports.triggers.low.request` 调用的是 `$notify`，再读 `monitor/account.mjs` 确认它只返回文字，不对外发送通知。

### 核准并启用

预览失败、范围不符或修订改变时停止，核实差异后重新预览。确认无误才执行：

```powershell
$approved = $target + @{revision = $plan.preview.revision}
$approved | ConvertTo-Json | global-jr service manage attach --file -
```

核对返回的 `attachments` 中有 `name: monitor` 且修订一致。若接入失败，重新预览和核准后再试。

### 按入口取回结果

**手动检查（`manual`）**：把 `run: {$check: 19}` 存为工作目录下的 `check.yaml`。用请求文件保留数字类型；动作名后直接跟 `19` 会传字符串。确认提交号未使用后执行：

```powershell
global-jr batch submit --id manual-1 check.yaml
global-jr batch wait manual-1
```

核对 `items[0].status` 为 `done`、`items[0].result` 为数字 `19`。此入口没有提醒规则，直接[退出接入](#退出接入)。

**自动提醒（`watch`）**：首次试跑用[模拟余额](../../examples/monitor/observe.yaml)上报序号 1、余额 19。对比上报前后的 `lastId`，只查本次新增的提交号：

```powershell
$before = global-jr service manage inspect | ConvertFrom-Json -AsHashtable
$previousId = ($before.triggers | Where-Object { $_.name -eq 'low' -and $_.object -eq 'demo' }).lastId
global-jr service manage observe --file ./monitor/observe.yaml
$view = global-jr service manage inspect | ConvertFrom-Json -AsHashtable
$id = ($view.triggers | Where-Object { $_.name -eq 'low' -and $_.object -eq 'demo' }).lastId
if ($id -and $id -ne $previousId) { global-jr batch wait $id }
```

核对 `items[0].status` 为 `done`、`items[0].result` 为文字 `demo: 19`。没有新号时，检查[规则进度](../hosting/events.md#控制规则和批次)中的 `enabled`、`paused`、`pending` 和 `error`。重复序号不会产生新批次；要再次提醒，用递增的序号先报 30，再报 19。

可继续试[事件订阅](../hosting/events.md#订阅和上报)，或[退出接入](#退出接入)。若想改用配置直接授权规则、复用已有的 `count`，另开[计数服务示例](../hosting/events.md#用计数服务试跑余额提醒)。

## 选择实现与换版

先在服务所在机器上恢复依赖并[选版](../installation/releases.md#安装与选版)。以下命令用默认实例。

将下表的选择保存为 `target.yaml`。例如使用方目录与服务配置目录相邻时，写 `{manifest: ../app/jr.yaml, alias: meter, entry: watch}`。

| 输入 | 含义 |
| --- | --- |
| `manifest` | 服务可读的清单。相对路径按服务配置所在目录解释。直接接入源码时填提供方的清单 |
| `alias` | 通过使用方接入时，`manifest` 填使用方清单，`alias` 选其中的源码、已安装包或已锁定发行依赖 |
| `entry` | 从 `exports.services` 选择一项。省略时采用 `defaultService`；没有默认入口时按提示选择 |
| `name` | 接入名，默认取 `alias`，未填别名时取项目名。用于查看和移除；服务中的动作和规则名仍按声明命名，冲突时拒绝 |
| `dev` | 只对受信的本地源码显式设为 `true`。监听已选源码，实现变化自动检查并重载，不覆盖新增授权 |

旧目标可继续单独使用 `project`，不能与 `manifest` 并写。两种输入都从 `preview.manifest` 核对路径。已有授权和原单见[迁移服务清单路径](../hosting/recovery.md#迁移服务清单路径)。

### 预览并启用

1. 用 `global-jr service manage preview-attach --file target.yaml` 连接已启动的实例。服务只按声明检查规则引用的动作和额度，不执行模块。
2. 在 `preview` 中核对来源 `kind`、`version`、入口、动作、规则、初始占用 `uses` 和将移除的动作 `removed`。业务代码和资源清单由部署方核实，实际输入在触发时校验。
3. 管理员批准后，将原输入另存为 `approved.yaml`，增加字段 `revision`，值取 `preview.revision`。
4. 执行 `global-jr service manage attach --file approved.yaml` 启用。此时会加载实现，可能立即触发到期规则。随后用 `global-jr service manage inspect` 核对 `attachments` 和 `plugins`。

**换包或切版**：沿用同一 `manifest`、`alias` 和接入名重新预览、确认。接入名已指向其他清单或别名时服务拒绝替换。新提交采用新绑定，在途任务和已登记待办沿用原绑定。

**源码重载**：`dev: true` 信任选定源码的实现变动。变更依赖、资源范围、清单或规则时重新授权。仅[迁移具名发行依赖的键名](../hosting/recovery.md#迁移服务清单路径)而不改变绑定时，可沿用原授权。自动重载失败保留旧绑定，查看 `attachments[].error`。

备份时连同状态文件保留整个授权目录，包括动作归档（如 `jobs.json.grants/objects/`）。动态接入与配置绑定依赖的原件不同，见[保存和恢复](../hosting/recovery.md#保存和恢复)。

## 订阅和上报

要让已开放的 `check` 响应事件，按[注册和取消 `signal`](../hosting/events.md#订阅和上报)操作。要让另一个项目采样余额并上报，用 [`events.observe`](../hosting/events.md#从请求上报)。管理员可[授予受限身份](instances.md#管理输入和受限上报)，让上报方只操作 `balance/demo`；核对触发结果仍由有权限的用户完成。

## 退出接入

先取消引用这些动作的动态订阅，否则移除会被拒绝。若已[取消 `signal`](../hosting/events.md#取消动态订阅)或从未注册它，跳过第一行。逐行执行，失败时停下。随接入启用的规则一并移除。

最后一行会关停整个服务，只用于已核对身份、无人共用的测试实例：

```powershell
@{name='signal'} | ConvertTo-Json | global-jr service manage unsubscribe --file -
@{name='monitor'} | ConvertTo-Json | global-jr service manage detach --file -
global-jr service shutdown
```

`detach` 不卸载项目，也不删除原批次。仍可查询原单，不能用 `rerun` 再调用已撤销的实现。
