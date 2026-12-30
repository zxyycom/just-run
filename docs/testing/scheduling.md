# 验证资源调度与保存

准备好[源码与内核](../development/setup.md#从本仓运行)，按[隔离与证据](strategy.md#隔离与证据)在 JR 根目录运行。按改动选[准入](#选择准入场景)、[插队](#验证插队与回接)、[同批关系](#验证同批关系)或[恢复](#验证保存和恢复)。可按[领域补验](strategy.md#选择检查)，也可单独复跑。

验收时对照实际启动记录、回执与占用。内核取票只证明已记为在途；修改内核或更新指针时须[另验内核](#何时另验内核)。

## 选择准入场景

先确认测试走的是完整入口：

- 带 `limits` 的配置用 [`loadConfig`](../../plugins/local/modules.ts)，带 `schedule` 的请求用 [`expandRequest`](../../plugins/dsl/request.ts)。仅取部分信息的 `loadRegistry` 和 `expand` 分别只返回绑定和任务，遇到上述字段会拒绝。
- [JR 调度适配](../../plugins/execution/scheduling/scheduler.ts)新建和恢复都用 [`host` 模式](../../vendor/scheduler-core/docs/resources/state.md#初次超限模式)，由 JR 负责初次超限。
- 对照 [`Dispatch` 和 `Lease`](../../plugins/contracts/model.ts) 检查动作看到的结果，不把内核票据当成业务回执。

| 边界 | 单独复跑 | 观察点 |
| --- | --- | --- |
| 外部租约 | [`node --test tests/scheduling/external-lease.test.ts`](../../tests/scheduling/external-lease.test.ts) | 带旧 `priority` 的申请被拒且不占号；重启保留暂停，拒绝与排队事实矛盾的状态 |
| 组合额度 | [`node --test tests/scheduling/resource-policy.test.ts`](../../tests/scheduling/resource-policy.test.ts) | 核对映射、汇合和批内限制 |
| 绑定授权 | [`node --test tests/hosting/host-bindings.test.ts`](../../tests/hosting/host-bindings.test.ts) | 激活时拒绝越权和溢出，换版互相隔离。Windows 需能在临时目录创建目录联接 |
| 批内额度与通知 | [`node --test tests/scheduling/scheduled.test.ts`](../../tests/scheduling/scheduled.test.ts) | 查 `ctx.wait()` 通知和共享余额。单项清理保留批内池，整批退出后同号可换上限 |
| 共享等待者 | [`quota-usage.test.ts`](../../tests/scheduling/quota-usage.test.ts) · [`recover.test.ts`](../../tests/scheduling/recover.test.ts) | 首个等待者退出后，若剩余等待者已暂停，恢复额度也不能放行。解除暂停后只执行一次 |
| 混合队列补位 | [`node --test tests/scheduling/quota-usage.test.ts`](../../tests/scheduling/quota-usage.test.ts) | 前项等 CPU 和 GPU，后项只等 GPU。扩 CPU 时后项继续等；扩 GPU 或降额使前项缺 CPU 时后项能补位 |
| 等待撤销与重试 | [`quota-usage.test.ts`](../../tests/scheduling/quota-usage.test.ts) | 查互等。GPU 余 2，两项各争 1。先撤一项再调 `wait()`，增 1 的动作收到通知，增 2 仍被拒 |
| 管理入口 | [`node --test tests/scheduling/host-usage.test.ts`](../../tests/scheduling/host-usage.test.ts) | 查暂停、撤销和组合子批的联动 |
| [跨提交控制](../../plugins/service/docs/requests/executions.md) | [`node --test tests/scheduling/host-executions.test.ts`](../../tests/scheduling/host-executions.test.ts) | 选错一项整组拒绝；前置和后继共同停止；重跑按选择顺序返回新执行，清理后按操作号续查和重放 |
| [同批和跨批改序](../../plugins/service/docs/operations/queue.md#调整申请顺序) | [`node --test tests/scheduling/reorder.test.ts`](../../tests/scheduling/reorder.test.ts) | 重启保留队序、逐项暂停、动态申请号和截止时间。接回前其他池可补位，同池后项不能抢占前项本轮可获配的份额 |
| 实例与动作共池 | [`node --test tests/hosting/instance-usage.test.ts`](../../tests/hosting/instance-usage.test.ts) | 查共享、取消、关闭与未确认释放。另用[包外消费](runtime.md#打包和消费-node-库)验公开类型和示例 |

### 实际入口与跨进程准入

无项目场景要能在 JR 项目外创建临时目录。涉及服务时准备空闲回环端口。前两项默认用源码入口，验交付物时可改用[制品 CLI 文件](service.md#用制品复跑)。

| 专项 | 单独复跑 | 观察点 |
| --- | --- | --- |
| 项目入口与本地准入 | [`node tests/service/entrypoints.integration.ts`](../../tests/service/entrypoints.integration.ts) | 对照直绑命令、YAML、`run` 和 `openActions` 的选源与超限，超限时业务零调用。嵌套取消见[进程内测试](../../tests/service/entrypoints.test.ts) |
| 实例选取和断线续查 | [`node tests/service/entrypoints-service.integration.ts`](../../tests/service/entrypoints-service.integration.ts) | 查默认与具名实例、拒绝和断线续查 |
| 租约与托管任务共池 | [`node tests/scheduling/external-lease.integration.ts`](../../tests/scheduling/external-lease.integration.ts) | 查两个外部进程与托管任务争用同一池、撤销、降额与重启归还 |

## 验证插队与回接

[待激活](../../plugins/service/docs/requests/batches.md#待激活)和[插队](../../plugins/service/docs/operations/queue.md#插队激活)的命令、接管身份与权限从[服务入口](service.md#选择源码检查)验收。在进程内宿主另查[两批回执](../../plugins/service/docs/requests/batches.md#插队后核对回接)、实际启动记录与管理视图：

| 要验证的边界 | 单独复跑 | 观察点 |
| --- | --- | --- |
| 指定回接与共享申请改序 | [`node --test tests/scheduling/host-executions.test.ts`](../../tests/scheduling/host-executions.test.ts) | 核对 `main` 结算而 `report` 未运行时只解除插队等待；首个等待者退出后，用原引用和 `queueVersion: 2` 移动共享申请 |
| 求键、接管身份与结算 | [`node --test tests/relations/activation.test.ts`](../../tests/relations/activation.test.ts) | 核对激活前不求键；复用批号或旧项已开始求键时，旧意向被拒绝。一项失败而另一项未确认时不能回接；两次插队重叠时，重启只补尚未完成的回接 |
| 并发、重放与手动控制 | [`node --test tests/scheduling/reorder.test.ts`](../../tests/scheduling/reorder.test.ts) | 对照修订、旧批身份和暂停范围冲突；同一意向只改序一次，重开与回接不覆盖后续改序、手动暂停、停止或撤销 |
| 根调用持有额度 | [`node --test tests/scheduling/host-usage.test.ts`](../../tests/scheduling/host-usage.test.ts) | 让动作占 CPU 等显存，插队暂停报 409，普通改序仍可用原修订 |
| 根票不占额度，子调用仍占用 | [`node --test tests/scheduling/insert-quota.test.ts`](../../tests/scheduling/insert-quota.test.ts) | 对照子调用等 GPU 时是否归还 CPU：仍持有时报 409，两批回执与管理视图不变；归还后允许插队，核对自动回接、旧批完成及占用归零 |
| [求键中断](../../plugins/service/docs/operations/recovery.md#中断后核对) | [`node --test tests/scheduling/insert-key-recovery.test.ts`](../../tests/scheduling/insert-key-recovery.test.ts) | 另一批先接回同键子调用，重启后父项和旧项各执行一次。原位接回时若父项已受理但结果未明，不重发父项，旧项继续等 |

## 验证同批关系

按[同批前置关系](../../plugins/execution/docs/scheduling.md#同批前置关系)核对进程内宿主。`bun run gate --scope relations` 覆盖下列场景及[插队激活](#验证插队与回接)中的接管身份检查。要验证 CLI 提交和续查，另选[服务入口](service.md#选择源码检查)。

| 观察点 | 单独复跑 |
| --- | --- |
| 用 `variants` 查预览，用 `tasks` 查托管后的[失败阻断与清理](strategy.md#示例失败后清理)和重跑 | [`node --test tests/relations/dispatch.test.ts`](../../tests/relations/dispatch.test.ts) |
| 暂停、单项和整批停止、取消未确认时后继仍等待 | [`node --test tests/relations/control.test.ts`](../../tests/relations/control.test.ts) |
| 在结算和派发之间重启、同键续查后放行后继 | [`node --test tests/relations/recovery.test.ts`](../../tests/relations/recovery.test.ts) |
| 重开后同键共享项只启动一次，原票归还后，后继按新队序获配 | [`node --test tests/relations/queue.test.ts`](../../tests/relations/queue.test.ts) |

## 验证保存和恢复

先固定中断点，在隔离副本中分别核对**重开前已落盘的内容、重开后的回执和实际外发**。同一状态只交给一个写入方。比较写入量见[准入与保存成本](../development/performance.md#准入与保存成本)。

| 现象 | 单独复跑 | 观察点 |
| --- | --- | --- |
| 重启后重新计时、重扣或整批控制不一致 | [`node --test tests/scheduling/recover.test.ts`](../../tests/scheduling/recover.test.ts) | 保留截止时间，丢失获配通知不重扣。撤回临时需求 B → A 后重建；原实例和恢复实例都整批暂停再解除，每步的 A、B 队序、状态及完整调度快照应一致 |
| 旧池残留、丢失排位或重放又外发 | [`node --test tests/hosting/persistence.test.ts`](../../tests/hosting/persistence.test.ts) | 先查完整快照中的池数，再从关闭前复制的检查点和增量恢复。排队批次按原票、原序执行，同号新批可换上限。已完成项不重跑，按原号重放对照回执与上游记录 |
| 状态不一致或无法重开 | [`node --test tests/scheduling/store.test.ts`](../../tests/scheduling/store.test.ts) | 对照关系计划变更后的快照、增量头与恢复正文的准入版本。另查独占、缺段、损坏和换代中断 |
| 复用回执时读到旧值 | [`store.test.ts`](../../tests/scheduling/store.test.ts) 和 [`node --test tests/hosting/host.test.ts`](../../tests/hosting/host.test.ts) | 已结算项和同形可变项换位，修改可变项后与完整 JSON 对照。同键借用者应能看到进度，清理后同名新位置没有旧进度 |
| [停止意向已保存，取消未送达](../../plugins/service/docs/operations/recovery.md#保存停止意向后中断) | [`node --test tests/scheduling/recover-stop.test.ts`](../../tests/scheduling/recover-stop.test.ts) | 确认插队批的副本中有 `stopping: true`。独占排队项不进插件，回执 `cancelled`、票 `stopped`；已运行项保持 `unconfirmed`，共享票按原调用结算。动态接入缺归档时，补回原件再重开才允许补撤 |
| 上游已受理，重启又发单或续查旧进度 | [`node --test tests/hosting/resume.test.ts`](../../tests/hosting/resume.test.ts) | 连续保存两页，核对最后进度、发单次数、接管身份和结果。切版或缺归档时按[绑定来源](service.md#区分两条恢复路径)另验 |

### 升级和拒绝恢复

- 按[升级和回退](../../plugins/service/docs/operations/recovery.md#升级和回退)核对主文件和增量的准入版本。版本 3 中失去策略的遗留批内池只清一次；无任务但仍有策略的池要保留。
- 用 [`recover.test.ts`](../../tests/scheduling/recover.test.ts) 验证拒绝无版本、旧版本和旧批次策略；[`store.test.ts`](../../tests/scheduling/store.test.ts) 验证摘要链有效仍能识别旧调度增量。
- 在 [`persistence.test.ts`](../../tests/hosting/persistence.test.ts) 中分别移除待激活项的位置和排队原调用的登记，应拒绝启动且原件不变。
- 状态不兼容时，只在隔离副本演练旧版排空、停写备份、新目录启动和整套回退。回退前也须排空并核实外发，保留原件，不改写版本号或换号重投。

### 换一个中断点

要判断[插件接续](../../plugins/execution/docs/context.md#子调用和外部工作)读到了哪次保存的进度，用[中断和重放样例](_resources/scheduling/interrupt.md)依次模拟两次中断。每个进程同时只准备一个隔离现场。真实备份按[保存和恢复](../../plugins/service/docs/operations/recovery.md#保存和恢复)操作。

两组的结果都是 `17`，区别在[合成上游](../../tests/hosting/persistence.mjs)的记录：保存第 1 页后应为 `发b;查17/1;`，又保存第 2 页后应为 `发b;查17/2;`。各组都只发单一次，续查和完成后重放沿用本组的 `submissionId`，重放不增加记录。

## 何时另验内核

变更内核、更新 JR 的内核指针，或需要把问题定位到内核时，按[内核工作流](../../vendor/scheduler-core/workflows/README.md#组合与等待)选对应场景。例如资源映射看 `resources.ts`，排队准入看 `queue.ts`，互等看 `waiting.ts`。

内核脚本在 `vendor/scheduler-core` 目录运行，无需安装依赖。以下 PowerShell 示例只验收队列：

```powershell
Push-Location vendor/scheduler-core
try { node workflows/queue.ts } finally { Pop-Location }
```

回到 JR 根目录，用上面对应的宿主场景核对实际派发、回执和恢复。内核变更与 JR 指针更新分别记录结果。
