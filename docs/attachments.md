# 从空实例接入项目

在[已运行的受信实例](instances.md#第一次启动)上，管理员选择[项目声明的服务入口](projects.md#声明服务入口)。用 `preview-attach` 看将开放什么，核准后用 `attach` 启用。接入自己的源码、包或发行版见[选择实现与换版](#选择实现与换版)；动作已经启用时可直接[订阅和上报](#订阅和上报)。

## 试跑余额提醒

在空工作目录中用 PowerShell 7.4+ 操作。先启动自己的空实例，确认 `global-jr service health --connect-only` 返回预期的 `instance` 和 `admin: true`。下例使用 `default`；换实例时，所有服务和批次命令都加相同的 `--instance 名称`。

从完整安装版复制[监测项目](../examples/monitor/jr.yaml)到新目录。以下请求交给本机服务，项目路径必须在服务所在机器上可读：

```powershell
$root = Split-Path (global-jr check | ConvertFrom-Json).readme
Copy-Item -LiteralPath (Join-Path $root 'examples/monitor') -Destination . -Recurse
$target = @{project = (Resolve-Path ./monitor/jr.yaml).Path}
$plan = $target | ConvertTo-Json | global-jr service manage preview-attach --file - | ConvertFrom-Json -AsHashtable
$plan.preview | ConvertTo-Json -Depth 8
```

核对 `project` 是刚复制的清单，`entry` 为 `watch`，`actions` 只有 `check` 和 `notify`，`rules` 仅一项且 `rules[0].name` 为 `low`，`removed` 为空。对照清单检查规则请求；示例只返回提醒文字。

只开放手动检查时，先设置 `$target.entry = 'manual'`，重新执行上面的 `$plan = …` 和预览输出两行，确认只有 `check`、没有规则。无论选哪个入口，都给原输入加上本次核准的修订。若接入失败，停在此处，重新预览并检查差异：

```powershell
$approved = $target + @{revision = $plan.preview.revision}
$approved | ConvertTo-Json | global-jr service manage attach --file -
```

核对返回的 `attachments` 中有 `name: monitor` 且修订一致。若选了 `manual`，把 `run: {$check: 19}` 存为 `check.yaml`，执行 `global-jr batch submit --id manual-1 check.yaml`、`global-jr batch wait manual-1`，核对首项结果为数字 `19`，然后[退出接入](#退出接入)。

选了 `watch` 时，[上报模拟余额](../examples/monitor/observe.yaml)并按触发产生的提交号取结果：

```powershell
global-jr service manage observe --file ./monitor/observe.yaml
$view = global-jr service manage inspect | ConvertFrom-Json -AsHashtable
$id = ($view.triggers | Where-Object { $_.name -eq 'low' -and $_.object -eq 'demo' }).lastId
if ($id) { global-jr batch wait $id }
```

`items[0].status` 应为 `done`，`result` 为 `demo: 19`。没有新号时检查规则的 `enabled`、`paused`、`pending` 和 `error`。重复序号不会产生新批次；用更大序号报告余额恢复到 30，再跌破 20 才会再次提醒。可继续试[事件订阅](#订阅和上报)，或[退出接入](#退出接入)。

## 选择实现与换版

将下表的选择保存为 `target.yaml`。例如在使用方项目目录与服务配置目录相邻时，写 `{project: ../app/jr.yaml, alias: meter, entry: watch}`。先在服务所在机器上恢复依赖并选版。

| 输入 | 含义 |
| --- | --- |
| `project` | 服务可读的清单。相对路径按服务配置所在目录解释。直接接入源码时填提供方的清单 |
| `alias` | 通过使用方接入时，`project` 填使用方清单，`alias` 选其中的源码、已安装包或已锁定发行依赖 |
| `entry` | 从 `exports.services` 选择一项。省略时采用 `defaultService`；没有默认入口时按提示选择 |
| `name` | 接入名，默认取依赖别名或项目名。用于查看和移除；服务中的动作和规则名仍按声明命名，冲突时拒绝 |
| `dev` | 只对受信的本地源码显式设为 `true`。监听已选源码，实现变化自动检查并重载，不覆盖新增授权 |

1. 执行 `global-jr service manage preview-attach --file target.yaml`。服务按声明检查触发规则引用的动作和额度，不执行模块。核对 `preview` 中的来源 `kind`、`version`、入口、动作、规则、初始占用 `uses` 和将移除的动作 `removed`。实际输入仍在触发时校验；业务代码和资源清单由部署方核实。
2. 管理员批准后，将原输入另存为 `approved.yaml`，增加字段 `revision`，值取 `preview.revision`。用 `global-jr service manage attach --file approved.yaml` 启用。此时会加载实现，可能立即触发到期规则。用 `global-jr service manage inspect` 核对 `attachments` 和 `plugins`。
3. 换包或切换发行版本后，沿用同一 `project`、`alias` 和接入名重新预览、确认。新提交采用新绑定，在途任务和已登记待办沿用原绑定。`dev: true` 信任选定源码的实现变动；变更依赖、资源范围、清单或规则时重新授权。自动重载失败保留旧绑定，查看 `attachments[].error`。

备份时连同状态文件保留整个授权目录，包括动作归档（如 `jobs.json.grants/objects/`）。动态接入与配置绑定依赖的原件不同，见[保存和恢复](hosting.md#保存和恢复)。

## 订阅和上报

管理员用 `actions` 限定订阅可调用的已启用动作，包括嵌套动作和回调。`when` 按[触发条件](hosting.md#选择触发条件)填写。订阅随服务状态恢复；只需进程内回调时用 [`createEvents`](../packages/runtime/README.md#本地事件和计时)。

例如，让上例的 `check` 响应 `refreshed` 事件。保存为 `signal.yaml`：

```yaml
name: signal
objects: [demo]
actions: [check]
when: {event: refreshed, debounce: 2000}
request: {run: {$check: 19}}
```

在同一个测试实例上注册、上报，再查进度：

```powershell
global-jr service manage subscribe --file signal.yaml
@{source='refreshed'; object='demo'; sequence=1} | ConvertTo-Json | global-jr service manage event --file -
Start-Sleep -Seconds 2
global-jr service manage inspect
```

最后一次事件后静默两秒才提交。在 `triggers` 中找到 `signal`，若尚无 `lastId`，稍后再查。用 `global-jr batch wait <lastId>` 核对结果 `19`。新订阅不重放历史；每次上报递增 `sequence`。数值用 `observe`，另传 `value`。部署[受限上报方](instances.md#管理输入和受限上报)时，凭据要匹配来源和对象。

### 从请求上报

从完整发行版复制整个 [`plugins/events/`](../plugins/events/jr.yaml) 到工作目录，保留相对路径。在 `monitor/` 旁新建 `jr.yaml`：

```yaml
plugins:
  events: ./plugins/events/jr.yaml
  sample: {module: ./monitor/account.mjs#check, readOnly: true}
```

`subscribe`、`unsubscribe` 需要管理权，`emit` 对应终端的 `event`，`observe` 可以用只读动作取值。它们沿用[客户端动作的连接方式](hosting.md#用动作提交和查询)。默认空实例只有本机管理密钥；先按[受限上报](instances.md#管理输入和受限上报)配置 `JR_REPORT` 并确认 `watch` 已启用，再按实际地址准备 `report.yaml`：

```yaml
run:
  $events.observe:
    connect: 127.0.0.1:7310
    tokenEnv: JR_REPORT
    source: balance
    object: demo
    sequence: 2
    value: {$sample: 30}
```

在工作目录用 `global-jr preview report.yaml` 核对输入，确认后执行 `global-jr run report.yaml`。`accepted: true` 表示服务处理了上报，不是提醒结果。上例承接首次上报，用序号 2 恢复阈值；若已上报过，改用更大序号。

另一个随版项目 [`plugins/time/`](../plugins/time/jr.yaml) 的 `after` 只计算下次时刻。将它绑定为 `time` 后，`run: {$time.after: {at: 1000, delay: 5000}}` 得到 `{nextAt: 6000}`，单位为毫秒。`delay: null` 返回停检信号，见[时间策略](hosting.md#选择触发条件)。

## 退出接入

先取消引用这些动作的动态订阅；清单规则随接入移除。未注册 `signal` 时跳过第一行。最后一行只用于自己的独立测试实例：

```powershell
@{name='signal'} | ConvertTo-Json | global-jr service manage unsubscribe --file -
@{name='monitor'} | ConvertTo-Json | global-jr service manage detach --file -
global-jr service shutdown
```

`detach` 不卸载项目，也不删除原批次。仍可查询原单，不能用 `rerun` 再调用已撤销的实现。
