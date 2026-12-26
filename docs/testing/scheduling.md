# 验证资源调度与保存

[文档导航](../document-navigation.md) · [复跑入口](strategy.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

准备好[源码和内核检出](../development/setup.md#从本仓运行)后，从 **JR 根目录**运行相关测试。可按[领域补验](strategy.md#选择检查)，也可用下列命令单独复跑。修改内核或更新指针时，再[单独验收内核](#何时另验内核)。

## 选择准入场景

核对适配边界：

- 带 `limits` 的配置用 [`loadConfig`](../../plugins/local/modules.ts)，带 `schedule` 的请求用 [`expandRequest`](../../plugins/dsl/request.ts)。仅取部分信息的 `loadRegistry` 和 `expand` 分别只返回绑定和任务，遇到上述字段会拒绝。
- [JR 调度适配](../../plugins/execution/scheduling/scheduler.ts)新建和恢复都用 [`host` 模式](../../vendor/scheduler-core/docs/resources/state.md#初次超限模式)，由 JR 负责初次超限。
- 对照 [`Dispatch` 和 `Lease`](../../plugins/contracts/model.ts) 检查动作看到的结果，不把内核票据当成业务回执。

| 要核对的边界 | 命令与观察点 |
| --- | --- |
| 外部租约 | [`node --test tests/scheduling/external-lease.test.ts`](../../tests/scheduling/external-lease.test.ts) 查拒绝旧请求不占号、重启保留暂停和队列状态一致性 |
| 组合额度 | [`node --test tests/scheduling/resource-policy.test.ts`](../../tests/scheduling/resource-policy.test.ts) 查映射、汇合和批内限制 |
| 绑定授权 | [`node --test tests/hosting/host-bindings.test.ts`](../../tests/hosting/host-bindings.test.ts) 查激活时的越权、溢出和换版隔离，Windows 需能在临时目录创建目录联接 |
| 共享等待者与批内额度 | [`node --test tests/scheduling/scheduled.test.ts`](../../tests/scheduling/scheduled.test.ts) 查 `ctx.wait()` 通知和共享等待者。对照单项清理与整批退出，核对批内池去留和共享余额 |
| 混合队列补位 | [`node --test tests/scheduling/quota-usage.test.ts`](../../tests/scheduling/quota-usage.test.ts) 前项等 CPU 和 GPU，后项只等 GPU。扩 CPU 时后项继续等；扩 GPU 或降额使前项缺 CPU 时后项能补位 |
| 等待撤销与重试 | [`quota-usage.test.ts`](../../tests/scheduling/quota-usage.test.ts) 查互等。GPU 余 2，两项各争 1，先撤一项再调 `wait()`：增 1 的动作收到通知，增 2 仍被拒 |
| 管理入口 | [`node --test tests/scheduling/host-usage.test.ts`](../../tests/scheduling/host-usage.test.ts) 从管理入口查暂停、撤销和组合子批 |
| [跨提交控制](../../plugins/service/docs/requests/executions.md) | [`node --test tests/scheduling/host-executions.test.ts`](../../tests/scheduling/host-executions.test.ts) 核对选错一项整组拒绝、前置和后继共同停止、重跑按选择顺序返回新执行，以及清理后按操作号续查和重放 |
| [同批和跨批改序](../../plugins/service/docs/operations/queue.md#调整申请顺序) | [`node --test tests/scheduling/reorder.test.ts`](../../tests/scheduling/reorder.test.ts) 对照队列和实际启动记录。重启保留顺序、逐项暂停、动态申请号和截止时间；接回申请前，其他池可补位，同池后项不能抢走前项本轮可获配的份额 |
| [待激活](../../plugins/service/docs/requests/batches.md#待激活)与[插队](../../plugins/service/docs/operations/queue.md#插队激活) | 命令、接管身份和权限见[服务入口](service.md#选择源码检查)；暂停范围、占用和回接见[插队场景](#验证插队与回接) |
| 实例与动作共池 | [`node --test tests/hosting/instance-usage.test.ts`](../../tests/hosting/instance-usage.test.ts) 查共享、取消、关闭和未确认释放。另用[包外消费](runtime.md#打包和消费-node-库)验收公开类型和示例 |

### 实际入口与跨进程准入

| 专项 | 命令与观察点 |
| --- | --- |
| 项目入口与本地准入 | [`node tests/service/entrypoints.integration.ts`](../../tests/service/entrypoints.integration.ts) 对照直绑命令、YAML、`run` 和 `openActions` 的选源与超限。无项目场景需要在 JR 项目之外创建临时目录；嵌套取消见[进程内测试](../../tests/service/entrypoints.test.ts) |
| 实例选取和断线续查 | [`node tests/service/entrypoints-service.integration.ts`](../../tests/service/entrypoints-service.integration.ts) 查默认与具名实例、拒绝和断线续查 |
| 租约与托管任务共池 | [`node tests/scheduling/external-lease.integration.ts`](../../tests/scheduling/external-lease.integration.ts) 查两个外部进程与托管任务争用同一池、撤销、降额与重启归还 |

## 验证插队与回接

在进程内宿主对照[两批回执](../../plugins/service/docs/requests/batches.md#插队后核对回接)、实际启动记录与管理视图。按要排查的现象选择：

| 要验证的边界 | 命令与观察点 |
| --- | --- |
| 指定回接与共享申请改序 | [`node --test tests/scheduling/host-executions.test.ts`](../../tests/scheduling/host-executions.test.ts) 核对 `main` 结算而 `report` 未运行时只解除插队等待；首个等待者退出后，用原引用和 `queueVersion: 2` 移动共享申请 |
| 求键、接管身份与结算 | [`node --test tests/relations/activation.test.ts`](../../tests/relations/activation.test.ts) 核对激活前不求键；复用批号或旧项已开始求键时，旧意向被拒绝。一项失败而另一项未确认时不能回接；两次插队重叠时，重启只补尚未完成的回接 |
| 并发、重放与手动控制 | [`node --test tests/scheduling/reorder.test.ts`](../../tests/scheduling/reorder.test.ts) 查修订、旧批身份和暂停范围冲突；同一意向只改序一次，重开与回接不覆盖后续改序、手动暂停、停止或撤销 |
| 根调用持有额度 | [`node --test tests/scheduling/host-usage.test.ts`](../../tests/scheduling/host-usage.test.ts) 让动作占 CPU 等显存，插队暂停报 409，普通改序仍可用原修订 |
| 根票不占额度，子调用仍占用 | [`node --test tests/scheduling/insert-quota.test.ts`](../../tests/scheduling/insert-quota.test.ts) 对照子调用等 GPU 时是否归还 CPU：仍持有时报 409，两批回执与管理视图不变；归还后允许插队，核对自动回接、旧批完成及占用归零 |
| [求键中断](../../plugins/service/docs/operations/recovery.md#中断后核对) | [`node --test tests/scheduling/insert-key-recovery.test.ts`](../../tests/scheduling/insert-key-recovery.test.ts) 对照原位接回和另一批先接回同键子调用。查父项执行次数和旧项回接，已受理而结果未明的父项不得重发 |

## 验证同批关系

按[同批前置关系](../../plugins/execution/docs/scheduling.md#同批前置关系)核对进程内宿主。`bun run gate --scope relations` 覆盖下列场景及[插队激活](#验证插队与回接)中的接管身份检查。要验证 CLI 提交和续查，另选[服务入口](service.md#选择源码检查)。

| 观察点 | 单独复跑 |
| --- | --- |
| `tasks` 和 `variants` 的预览与接管、[失败阻断与清理](strategy.md#示例失败后清理)、重跑 | [`node --test tests/relations/dispatch.test.ts`](../../tests/relations/dispatch.test.ts) |
| 暂停、单项和整批停止、取消未确认时后继仍等待 | [`node --test tests/relations/control.test.ts`](../../tests/relations/control.test.ts) |
| 在结算和派发之间重启、同键续查后放行后继 | [`node --test tests/relations/recovery.test.ts`](../../tests/relations/recovery.test.ts) |
| 前置结算后的获配顺序、重开后原票与外部租约的竞争 | [`node --test tests/relations/queue.test.ts`](../../tests/relations/queue.test.ts) |

## 验证保存和恢复

| 要排查的现象 | 命令与观察点 |
| --- | --- |
| 同版重启后重新计时或重扣 | [`node --test tests/scheduling/recover.test.ts`](../../tests/scheduling/recover.test.ts) 核对重启不重置截止时间、丢失获配通知不重扣 |
| 清理后仍有旧批的额度池 | [`node --test tests/hosting/persistence.test.ts`](../../tests/hosting/persistence.test.ts) 先查完整快照中的池数，再从关闭前复制的检查点和增量恢复，确认排队批次可继续、同号新批可换上限 |
| 遗留池重复清理 | [`node --test tests/scheduling/recover.test.ts`](../../tests/scheduling/recover.test.ts) 核对[遗留池](../../plugins/service/docs/operations/recovery.md#升级和回退)只清一次，保留无任务但仍有策略的池 |
| 重启后整批控制结果不一致 | [`node --test tests/scheduling/recover.test.ts`](../../tests/scheduling/recover.test.ts) 撤回临时需求 B → A 后从快照重建。两实例都先整批暂停再解除，每步核对 A、B 的队序、状态和完整调度快照 |
| 状态不一致或无法重开 | [`node --test tests/scheduling/store.test.ts`](../../tests/scheduling/store.test.ts) 查关系计划变更后的快照、增量头与恢复正文的准入版本，另验独占、缺段、损坏和换代中断 |
| 复用回执时读到旧值 | [`node --test tests/scheduling/store.test.ts`](../../tests/scheduling/store.test.ts) 交换已结算项和同形可变项的位置，修改可变项后对照完整 JSON。用 [`node --test tests/hosting/host.test.ts`](../../tests/hosting/host.test.ts) 查同键借用者能看到进度，清理后同名新位置没有旧进度 |
| 重启时丢失排位 | [`node --test tests/hosting/persistence.test.ts`](../../tests/hosting/persistence.test.ts) 对照完整快照和增量恢复的队序，放行后查实际执行顺序。分别移除待激活项的位置和排队原调用的登记，核对拒绝启动且原件未改 |
| [停止意向已保存，取消未送达](../../plugins/service/docs/operations/recovery.md#保存停止意向后中断) | [`node --test tests/scheduling/recover-stop.test.ts`](../../tests/scheduling/recover-stop.test.ts) 对照配置绑定与动态接入、普通与插队提交。独占排队项不进插件，回执 `cancelled`、票 `stopped`；已运行项保持 `unconfirmed`，共享票按原调用结算。动态接入缺归档时，补回原件再重开才允许补撤 |
| 上游已受理，重启又发单或续查旧进度 | [`node --test tests/hosting/resume.test.ts`](../../tests/hosting/resume.test.ts) 连续保存两页，核对最后一次进度、实际发单次数、原接管身份和结果。版本切换或归档缺件按[绑定来源](service.md#区分两条恢复路径)另验 |
| 恢复后换票、已完成项重跑或重放又联系上游 | [`node --test tests/hosting/persistence.test.ts`](../../tests/hosting/persistence.test.ts) 对照完整快照与增量恢复的原票和调用，核对已完成项及按原号重放的回执与上游记录 |

验证[升级边界](../../plugins/service/docs/operations/recovery.md#升级和回退)时，分别检查[拒绝旧调度快照和策略](../../tests/scheduling/recover.test.ts)、[拒绝启动后原件未改](../../tests/hosting/persistence.test.ts)、[摘要链有效时也能识别旧调度增量](../../tests/scheduling/store.test.ts)。另用隔离副本演练旧版排空、新目录启动和整套回退。

对照次数和写入量时见[准入与保存成本](../development/performance.md#准入与保存成本)。

### 换一个中断点

想看[插件接续](../../plugins/execution/docs/context.md#子调用和外部工作)拿到哪次保存的进度，在 JR 根目录调用[原单准备函数](../../tests/hosting/orders.ts)。下面在第 1 页保存成功后中断；改成 `[1, 2]` 就会在两次保存后中断。

```sh
node --input-type=module -e '
import { prepareOrders } from "./tests/hosting/orders.ts";
import { waitForReceipt } from "./tests/support/host.ts";
await using orders = await prepareOrders();
const { id, progress } = await orders.interrupt([1]);
const receipt = await orders.reopen(host => waitForReceipt(host, id));
console.log(progress, receipt, await orders.history());
'
```

对照中断前的进度、回执和[合成上游](../../tests/hosting/persistence.mjs)的记录。两个输入的结果都可能是 `17`。看 `发` 的次数和 `查` 后的页码，才能区分是否重发、接续到了哪一页。例如 `发b;查17/1;` 表示发了一次单，随后续查 17 号单的第 1 页。

要试完成后再重启重放，从 `interrupt` 的返回值中一并取出 `request`，在上面的 JavaScript 末尾追加以下两行，对照两次的 `submissionId` 和累计记录：

```js
const replay = await orders.reopen(host => host.submit(id, request));
console.log(replay, await orders.history());
```

每个进程一次只准备一个现场。函数临时切换 `JR_HOME`，等插件保存并暂停后，在宿主正常关闭前复制检查点和增量。`reopen` 从副本打开进程内宿主，回调结束就关闭；`await using` 在退出作用域时还原环境并删除临时目录。这里模拟的是中断时的磁盘状态，真实服务的备份按[保存和恢复](../../plugins/service/docs/operations/recovery.md#保存和恢复)操作。

## 何时另验内核

变更内核、更新 JR 的内核指针，或需要把问题定位到内核时，按[内核工作流](../../vendor/scheduler-core/workflows/README.md#组合与等待)选对应场景。例如资源映射看 `resources.ts`，排队准入看 `queue.ts`，互等看 `waiting.ts`。内核脚本在 **vendor/scheduler-core** 目录运行，内核本身无需安装依赖。以下 PowerShell 示例只验收队列：

```powershell
Push-Location vendor/scheduler-core
try { node workflows/queue.ts } finally { Pop-Location }
```

内核取票只证明已记为在途。回到 JR 根目录，用上面对应的宿主场景核对实际派发、回执和恢复。内核变更与 JR 指针更新分别记录结果。
