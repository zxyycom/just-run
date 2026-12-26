# 自动触发

规则决定何时产生**新请求**。自动请求和手动提交共用预检、调度额度、批次控制和回执。按规则来源选择授权方式：

- [接入监测项目](../service/attachments.md#接入监测项目试跑余额提醒)：管理员用 `attach` 启用入口的动作和规则。随版 `monitor` 示例上报 `demo` 的余额，返回提醒文字 `demo: 19`。
- [独立订阅](#订阅和上报)：已有动作时，管理员用 `subscribe` 增加持久规则。上报方只需获准报告对应来源和对象。
- [在配置中授权规则](#用计数服务试跑余额提醒)：部署方在顶层 `triggers` 点名授权。下例用 `count` 计算 `account` 的长度，返回数字 `7`。

## 选择触发条件

每条规则指定非空且不重复的 `objects`、一个 `when` 和一个普通请求对象 `request`。时间用 Unix 毫秒，间隔用毫秒。表中第二列的 `source` 只指服务配置顶层 `triggers` 中的授权字段。观测、余量和事件规则须单列匹配的来源，时间规则不填。项目入口与动态订阅直接在 `when` 中指定条件。

| `when` | 配置式授权的 `source` 与触发行为 |
| --- | --- |
| `{at: 1800000000000}` | 不写 `source`。指定时刻执行一次；加 `every: 300000` 从该时刻起每五分钟一次 |
| `{at: 1800000000000, policy: true}` | 不写 `source`。单项请求返回含 `nextAt` 的对象。填晚于本轮的绝对时刻，或用 `{nextAt: null}` 停检该对象。结算后缺少有效值则停检并记录错误 |
| `{source: balance, below: 20, reset: 30}` | `source: balance`。业务方通过 `observe` 报告余额。低于 20 触发一次，达到 30 后才再次允许触发 |
| `{available: cpu, below: 1, reset: 1}` | `source: cpu`。服务监测共享上限扣除在途占用后的余量，不是累计余额。提醒动作不能占用被监测额度，不能直接沿用计数示例中占用 `cpu` 的 `count` |
| `{event: changed, debounce: 10000}` | `source: changed`。用 `event` 代替 `observe`，省略 `value`。每个对象最后一次事件后静默十秒再提交；省略 `debounce` 则立即触发 |

- **传值**：在规则请求中用整值 `$trigger.object`、`$trigger.round`、`$trigger.at` 取得对象、轮次和触发时刻。阈值规则另有 `$trigger.value`。手动请求不会替换这些字符串。
- **上报顺序**：`observe` 和 `event` 的 `sequence` 是非负安全整数，按上报类型、来源和对象递增。旧序号、重复序号和 `dryRun: true` 不产生新提交。阈值须满足 `reset >= below`。
- **合并巡检**：同一时间规则的同一对象错过多轮或上一轮尚未结算时，只保留最新待办，适合刷新现状，不适合逐期结算。需要每轮重新采样时还要设计[动作查重键](../plugins/binding.md#嵌套调用与复用)。

随版项目 [`plugins/time/`](../../plugins/time/jr.yaml) 的 `after` 只计算下次时刻。将它绑定为 `time` 后，`run: {$time.after: {at: 1000, delay: 5000}}` 得到 `{nextAt: 6000}`，单位为毫秒。`delay: null` 返回 `{nextAt: null}`，用于停止该对象的巡检。

## 订阅和上报

管理员用 `actions` 限定订阅可调用的已启用动作，包括嵌套动作和回调。`when` 按[触发条件](#选择触发条件)填写。订阅随服务状态恢复；只需进程内回调时用 [`createEvents`](../../plugins/runtime/README.md#本地事件和计时)。

例如，在[监测项目](../service/attachments.md#接入监测项目试跑余额提醒)已接入的独立测试实例上，让 `check` 响应 `refreshed` 事件。保存为 `signal.yaml`：

```yaml
name: signal
objects: [demo]
actions: [check]
when: {event: refreshed, debounce: 2000}
request: {run: {$check: 19}}
```

以下用 PowerShell 7.4+ 和默认实例。若接入时用了其他名称，后续服务和批次命令都加原来的 `--instance 名称`。管理员先确认服务已启动，`check` 已启用。登记 `signal` 后上报一次事件并查看进度：

```powershell
global-jr service manage subscribe --file signal.yaml
@{source='refreshed'; object='demo'; sequence=1} | ConvertTo-Json | global-jr service manage event --file -
Start-Sleep -Seconds 2
global-jr service manage inspect
```

在 `triggers` 中按 `name: signal`、`object: demo` 查本次新增的 `lastId`。最后一次事件后静默两秒才提交；若尚无新号，稍后再查。把新号代入 `global-jr batch wait <lastId>`，核对首项为 `done`、结果为 `19`。

新订阅不重放历史。每次上报递增 `sequence`，数值用 `observe` 并另传 `value`。用[受限身份](../service/instances.md#管理输入和受限上报)时，凭据须匹配来源和对象；由管理员查新号，再由有批次权限的用户查结果。

### 取消动态订阅

`unsubscribe` 按订阅名移除动态规则。下面只取消 `signal`，保留 `monitor` 项目和已提交批次。若还要[退出接入](../service/attachments.md#退出接入)，先取消引用其动作的所有订阅。

```powershell
@{name='signal'} | ConvertTo-Json | global-jr service manage unsubscribe --file -
```

### 从请求上报

从完整发行版复制整个 [`plugins/events/`](../../plugins/events/jr.yaml) 到工作目录，保留相对路径。在 `monitor/` 旁新建 `jr.yaml`：

```yaml
plugins:
  events: ./plugins/events/jr.yaml
  sample: {module: ./monitor/account.mjs#check, readOnly: true}
```

`subscribe`、`unsubscribe` 需要管理权，`emit` 对应终端的 `event`，`observe` 可以用只读动作取值。它们沿用[客户端动作的连接方式](batch-actions.md)。

由管理员按[受限上报](../service/instances.md#管理输入和受限上报)授权 `balance/demo`，确认 [`watch`](../service/attachments.md#接入监测项目试跑余额提醒) 已启用。上报方在调用进程中注入 `JR_REPORT`，按实际地址准备 `report.yaml`：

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

在工作目录用 `global-jr preview report.yaml` 核对输入，确认后执行 `global-jr run report.yaml`。

`accepted: true` 表示服务处理了上报，不是提醒结果。本例承接 `monitor/observe.yaml` 的首次上报，用序号 2 恢复阈值；若已上报过，改用更大序号。

## 用计数服务试跑余额提醒

这条规则由部署方写在服务配置里，无需接入 `monitor`。单独准备[本机计数示例](batches.md#本机示例)的工作目录、计数模块和配置。不要覆盖随版 `examples/monitor` 或已接入的 `monitor/`。在新目录 `monitor/` 中创建 `jr.yaml`，令 `low` 监测 `account`，触发时调用 `$count`：

```yaml
exports:
  triggers:
    low:
      objects: [account]
      when: {source: balance, below: 20, reset: 30}
      request:
        run: {$count: $trigger.object}
```

把计数服务配置另存为 `.local/monitor.yaml`，改用空闲回环端口、新状态文件和独立日志（如 `state: monitor.json`、`log: monitor.log`）。仅在受信的单用户环境使用此无认证配置。

保留 `init`，在顶层增加以下授权。`manifest` 相对服务配置直接指向**定义规则的清单**，`actions` 只列允许该规则使用的服务端动作名，包括请求中的嵌套动作和回调：

```yaml
triggers:
  warn:
    manifest: ../monitor/jr.yaml
    rule: low
    source: balance
    actions: [count]
```

已有授权只把 `project` [改为 `manifest`](recovery.md#迁移服务清单路径)时，原规则的进度、暂停和停用状态不变。

运行 `global-jr serve .local/monitor.yaml`，确认 `started: true` 后，在另一终端以管理员权限报告一次余额：

```powershell
@{source='balance'; object='account'; sequence=1; value=19} | ConvertTo-Json | global-jr service manage --config .local/monitor.yaml observe --file -
global-jr service manage --config .local/monitor.yaml inspect
```

在 `triggers` 中找到 `name: warn`、`object: account`，将本次新增的 `lastId` 代入 `global-jr batch wait --config .local/monitor.yaml <提交号>`。首项应为 `done`，结果为 `7`（`account` 的长度）。重复报告同一序号不会产生新批次。

试完用 `global-jr service shutdown --config .local/monitor.yaml` 关闭自己的实例。

## 控制规则和批次

管理员用 [`service manage inspect`](management.md#检查目标服务) 按服务侧规则名和对象查看 `enabled`、`paused` 和下一计划时刻 `next`。`lastId` 指最近已提交的批次；出现 `pending` 或 `error` 时，先核对待办和原绑定，不要把上次结果当成本轮结果。

控制命令用服务侧名称，作用于该规则的全部对象。例如，在上述计数服务关停前暂停 `warn`：

```powershell
@{name='warn'} | ConvertTo-Json | global-jr service manage --config .local/monitor.yaml pause-trigger --file -
```

- `pause-trigger` 阻止新提交，但仍接收观测和事件。`resume-trigger` 恢复后可补到期巡检，不重放暂停期间的即时提醒。
- `disable-trigger` 停用规则，不再接收该规则的观测和事件。重新启用仍在授权范围内的规则用 `enable-trigger`，而非 `resume-trigger`。
- 已提交的工作[按提交号单独控制](batches.md#根据回执继续)。`batch pause` 不暂停整条规则。退出客户端不影响服务；关闭服务停止该进程的全部触发，重启按[快照](recovery.md#中断后核对)接续。
