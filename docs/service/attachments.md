# 从空实例接入项目

管理员在[已运行的受信实例](instances.md#第一次启动)上选择[项目声明的服务入口](../projects/manifest.md#声明服务入口)。先用 `preview-attach` 核对将开放的动作和规则，核准修订后用 `attach` 启用。

- [用自己的项目接入或换版](#选择实现与换版) · [退出接入](#退出接入)
- 动作已启用，只需加规则：[订阅和上报](../hosting/events.md#订阅和上报)。逐个配置动作或使用 `catalog` 换版：[激活项目动作](../hosting/management.md#激活项目动作)。

## 接入监测项目试跑余额提醒

本例用随版 `monitor` 的 `watch` 入口返回文字 `demo: 19`。只需手动检查时改选 `manual`。若要在服务配置中单列规则、复用已有的 `count` 动作，改用[计数服务示例](../hosting/events.md#用计数服务试跑余额提醒)。

在空工作目录中用 PowerShell 7.4+ 操作。先[启动](instances.md#第一次启动)自己的独立测试实例，确认 `global-jr service health --connect-only` 返回预期的 `instance` 和 `admin: true`。下例使用 `default`；换实例时，所有服务和批次命令都加相同的 `--instance 名称`。

从完整安装版复制[监测项目](../../examples/monitor/jr.yaml)到新目录。以下请求交给本机服务，项目路径必须在服务所在机器上可读：

```powershell
$root = Split-Path (global-jr check | ConvertFrom-Json).readme
Copy-Item -LiteralPath (Join-Path $root 'examples/monitor') -Destination . -Recurse
$target = @{project = (Resolve-Path ./monitor/jr.yaml).Path}
$plan = $target | ConvertTo-Json | global-jr service manage preview-attach --file - | ConvertFrom-Json -AsHashtable
$plan.preview | ConvertTo-Json -Depth 8
```

核对 `project` 是刚复制的清单，`entry` 为 `watch`，`actions` 只有 `check` 和 `notify`，`rules` 仅一项且 `rules[0].name` 为 `low`，`removed` 为空。对照清单检查规则请求；示例只返回提醒文字。

只开放手动检查时，先设置 `$target.entry = 'manual'`，重新执行上面的 `$plan = …` 和预览输出两行，确认只有 `check`、没有规则。预览失败或修订有变化时，先重新预览并核对差异。确认无误后，给原输入加上本次核准的修订：

```powershell
$approved = $target + @{revision = $plan.preview.revision}
$approved | ConvertTo-Json | global-jr service manage attach --file -
```

接入失败时先停下，重新核准修订。成功后核对返回的 `attachments` 中有 `name: monitor` 且修订一致。若选了 `manual`，把 `run: {$check: 19}` 存为 `check.yaml`，执行 `global-jr batch submit --id manual-1 check.yaml`、`global-jr batch wait manual-1`，核对首项结果为数字 `19`，然后[退出接入](#退出接入)。

选了 `watch` 时，首次试跑可直接[上报模拟余额](../../examples/monitor/observe.yaml)并按触发产生的提交号取结果：

```powershell
$before = global-jr service manage inspect | ConvertFrom-Json -AsHashtable
$previousId = ($before.triggers | Where-Object { $_.name -eq 'low' -and $_.object -eq 'demo' }).lastId
global-jr service manage observe --file ./monitor/observe.yaml
$view = global-jr service manage inspect | ConvertFrom-Json -AsHashtable
$id = ($view.triggers | Where-Object { $_.name -eq 'low' -and $_.object -eq 'demo' }).lastId
if ($id -and $id -ne $previousId) { global-jr batch wait $id }
```

`items[0].status` 应为 `done`，`result` 为 `demo: 19`。脚本对比上报前后的 `lastId`，只查新增的提交号。没有新号时检查规则的 `enabled`、`paused`、`pending` 和 `error`。重复序号不会产生新批次；用更大序号报告余额恢复到 30，再跌破 20 才会再次提醒。可继续试[事件订阅](../hosting/events.md#订阅和上报)，或[退出接入](#退出接入)。

## 选择实现与换版

将下表的选择保存为 `target.yaml`。例如在使用方项目目录与服务配置目录相邻时，写 `{project: ../app/jr.yaml, alias: meter, entry: watch}`。先在服务所在机器上恢复依赖并[选版](../installation/releases.md#安装与选版)。以下命令用默认实例。

| 输入 | 含义 |
| --- | --- |
| `project` | 服务可读的清单。相对路径按服务配置所在目录解释。直接接入源码时填提供方的清单 |
| `alias` | 通过使用方接入时，`project` 填使用方清单，`alias` 选其中的源码、已安装包或已锁定发行依赖 |
| `entry` | 从 `exports.services` 选择一项。省略时采用 `defaultService`；没有默认入口时按提示选择 |
| `name` | 接入名，默认取依赖别名或项目名。用于查看和移除；服务中的动作和规则名仍按声明命名，冲突时拒绝 |
| `dev` | 只对受信的本地源码显式设为 `true`。监听已选源码，实现变化自动检查并重载，不覆盖新增授权 |

1. 执行 `global-jr service manage preview-attach --file target.yaml`。预览只连接已启动的实例。服务按声明检查触发规则引用的动作和额度，不执行模块。核对 `preview` 中的来源 `kind`、`version`、入口、动作、规则、初始占用 `uses` 和将移除的动作 `removed`。实际输入仍在触发时校验；业务代码和资源清单由部署方核实。
2. 管理员批准后，将原输入另存为 `approved.yaml`，增加字段 `revision`，值取 `preview.revision`。用 `global-jr service manage attach --file approved.yaml` 启用。此时会加载实现，可能立即触发到期规则。用 `global-jr service manage inspect` 核对 `attachments` 和 `plugins`。
3. 换包或切换发行版本后，沿用同一 `project`、`alias` 和接入名重新预览、确认。接入名已指向其他项目或别名时服务拒绝替换。新提交采用新绑定，在途任务和已登记待办沿用原绑定。`dev: true` 信任选定源码的实现变动；变更依赖、资源范围、清单或规则时重新授权。自动重载失败保留旧绑定，查看 `attachments[].error`。

备份时连同状态文件保留整个授权目录，包括动作归档（如 `jobs.json.grants/objects/`）。动态接入与配置绑定依赖的原件不同，见[保存和恢复](../hosting/recovery.md#保存和恢复)。

## 订阅和上报

要让已开放的 `check` 响应事件，按[注册和取消 `signal`](../hosting/events.md#订阅和上报)操作。要让另一个项目采样余额并上报，用 [`events.observe`](../hosting/events.md#从请求上报)。管理员可[授予受限身份](instances.md#管理输入和受限上报)，让上报方只操作 `balance/demo`；核对触发结果仍由有权限的用户完成。

## 退出接入

先取消引用这些动作的动态订阅，否则移除会被拒绝。清单规则随接入移除。`signal` 未注册或已取消时跳过第一行。最后一行只用于自己的独立测试实例：

```powershell
@{name='signal'} | ConvertTo-Json | global-jr service manage unsubscribe --file -
@{name='monitor'} | ConvertTo-Json | global-jr service manage detach --file -
global-jr service shutdown
```

`detach` 不卸载项目，也不删除原批次。仍可查询原单，不能用 `rerun` 再调用已撤销的实现。
