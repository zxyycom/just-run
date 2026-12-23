# 验证资源调度与保存

[文档导航](../document-navigation.md) · [复跑入口](../development/guide.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

准备好[源码和内核检出](../development/guide.md#从本仓运行)后，从 **JR 根目录**直接运行与改动相关的工作流。只验收 JR 的请求展开、同批关系、宿主控制或保存恢复，无需先跑内核工作流。

## 选择准入场景

核对适配边界：带 `limits` 的配置用 [`loadConfig`](../../src/config.ts)，带 `schedule` 的请求用 [`expandRequest`](../../src/request.ts)。仅取部分信息的 `loadRegistry` 和 `expand` 分别只返回绑定和任务，遇到上述字段会拒绝。[JR 调度适配](../../src/scheduler.ts)新建和恢复都用 [`host` 模式](../../vendor/scheduler-core/docs/resources/state.md#初次超限模式)，由 JR 负责初次超限。对照 [`Dispatch` 和 `Lease`](../../src/model.ts) 检查动作看到的结果，不把内核票据当成业务回执。

| 要核对的边界 | 命令与观察点 |
| --- | --- |
| 项目入口与本地准入 | [`node workflows/entrypoints.ts`](../../workflows/entrypoints.ts) 对照直绑命令、YAML、`run` 和 `openProject` 的选源、超限与嵌套取消 |
| 跨进程协调 | [`node workflows/entrypoints-service.ts`](../../workflows/entrypoints-service.ts) 查默认与具名实例、拒绝和断线续查；[`node workflows/external-lease.ts`](../../workflows/external-lease.ts) 查两个外部进程与托管任务争用同一池、撤销、降额与重启归还 |
| 组合与授权 | [`node workflows/resource-policy.ts`](../../workflows/resource-policy.ts) 查映射、汇合和批内限制；[`node workflows/host-bindings.ts`](../../workflows/host-bindings.ts) 查激活时的越权、溢出和换版隔离，Windows 需能在临时目录创建目录联接 |
| 等待与控制 | [`node workflows/scheduled.ts`](../../workflows/scheduled.ts) 查 `ctx.wait()` 通知和共享等待者；[`node workflows/quota-usage.ts`](../../workflows/quota-usage.ts) 查混合队列、互等、撤销与降额；[`node workflows/host-usage.ts`](../../workflows/host-usage.ts) 从管理入口查暂停、撤销和组合子批 |
| [跨提交控制](../hosting/executions.md) | [`node workflows/host-executions.ts`](../../workflows/host-executions.ts) 核对选错一项整组拒绝、前置和后继共同停止、重跑按选择顺序返回新执行，以及清理后按操作号续查和重放 |
| [同批和跨批改序](../hosting/queue.md#调整申请顺序) | [`node workflows/reorder.ts`](../../workflows/reorder.ts) 对照队列和实际启动记录。重启保留顺序、逐项暂停、动态申请号和截止时间；接回申请前，其他池可补位，同池后项不能抢走前项本轮可获配的份额 |
| [待激活](../hosting/batches.md#待激活)与[插队](../hosting/queue.md#插队激活) | 命令、接管身份和权限见[服务入口](service.md#选择源码工作流)；暂停范围、占用和回接见[插队场景](#验证插队与回接) |
| 实例与动作共池 | [`node workflows/instance-usage.ts`](../../workflows/instance-usage.ts) 查共享、取消、关闭和未确认释放。另用[包外消费](runtime.md#打包和消费-node-库)验收公开类型和示例 |

## 验证插队与回接

在进程内宿主对照[两批回执](../hosting/batches.md#插队后核对回接)、实际启动记录与管理视图。按要排查的现象选择：

| 要验证的边界 | 命令与观察点 |
| --- | --- |
| 指定回接与共享申请改序 | [`node workflows/host-executions.ts`](../../workflows/host-executions.ts) 核对 `main` 结算而 `report` 未运行时只解除插队等待；首个等待者退出后，用原引用和 `queueVersion: 2` 移动共享申请 |
| 求键、接管身份与结算 | [`node workflows/relations.ts`](../../workflows/relations.ts) 核对激活前不求键；复用批号或旧项已开始求键时，旧意向被拒绝。一项失败而另一项未确认时不能回接；两次插队重叠时，重启只补尚未完成的回接 |
| 并发、重放与手动控制 | [`node workflows/reorder.ts`](../../workflows/reorder.ts) 查修订、旧批身份和暂停范围冲突；同一意向只改序一次，重开与回接不覆盖后续改序、手动暂停、停止或撤销 |
| 根调用持有额度 | [`node workflows/host-usage.ts`](../../workflows/host-usage.ts) 让动作占 CPU 等显存，插队暂停报 409，普通改序仍可用原修订 |
| 根票不占额度，子调用仍占用 | [`node workflows/insert-quota.ts`](../../workflows/insert-quota.ts) 对照子调用等 GPU 时是否归还 CPU：仍持有时报 409，两批回执与管理视图不变；归还后允许插队，核对自动回接、旧批完成及占用归零 |
| [求键中断](../hosting/recovery.md#中断后核对) | [`node workflows/insert-key-recovery.ts`](../../workflows/insert-key-recovery.ts) 对照原位接回和另一批先接回同键子调用。查父项执行次数和旧项回接，已受理而结果未明的父项不得重发 |

## 验证同批关系

按[同批前置关系](../execution/scheduling.md#同批前置关系)运行 [`node workflows/relations.ts`](../../workflows/relations.ts)。脚本用进程内宿主对照 `tasks` 和 `variants`，核对预览与接管校验、无人查询时的派发、[失败阻断与清理](strategy.md#示例失败后清理)、单项和整批停止、重启接续与重跑。要验证通过 CLI 提交和续查，另选[服务入口](service.md#验证托管服务)。

## 验证保存和恢复

| 要排查的现象 | 命令与观察点 |
| --- | --- |
| 同版重启后重新计时或重扣 | [`node workflows/recover.ts`](../../workflows/recover.ts) 核对重启不重置截止时间、丢失获配通知不重扣 |
| [升级边界](../hosting/recovery.md#升级和回退) | [`node workflows/recover.ts`](../../workflows/recover.ts) 拒绝旧调度快照和策略；[`node workflows/persistence.ts`](../../workflows/persistence.ts) 核对拒绝启动且原件未改；[`node workflows/store.ts`](../../workflows/store.ts) 在摘要链有效时也拒绝混入旧调度增量。另用隔离副本演练旧版排空、新目录启动和整套回退 |
| 状态不一致或无法重开 | [`node workflows/store.ts`](../../workflows/store.ts) 查关系计划变更后的快照、增量头与恢复正文的准入版本，另验独占、缺段、损坏和换代中断 |
| 重启时丢失排位 | [`node workflows/persistence.ts`](../../workflows/persistence.ts) 对照完整快照和增量恢复的队序，放行后查实际执行顺序。分别移除待激活项的位置和排队原调用的登记，核对拒绝启动且原件未改 |
| [停止意向已保存，取消未送达](../hosting/recovery.md#保存停止意向后中断) | [`node workflows/recover-stop.ts`](../../workflows/recover-stop.ts) 对照配置绑定与动态接入、普通与插队提交。独占排队项不进插件，回执 `cancelled`、票 `stopped`；已运行项保持 `unconfirmed`，共享票按原调用结算。动态接入缺归档时，补回原件再重开才允许补撤 |
| 上游已受理，重启又发单或续查旧进度 | [`node --test tests/hosting/resume.test.ts`](../../tests/hosting/resume.test.ts) 连续保存两页，核对最后一次进度、实际发单次数、原接管身份和结果。版本切换或归档缺件按[绑定来源](service.md#区分两条恢复路径)另验 |
| 恢复后换票、已完成项重跑或重放又联系上游 | [`node workflows/persistence.ts`](../../workflows/persistence.ts) 对照完整快照与增量恢复的原票和调用，核对已完成项及按原号重放的回执与上游记录 |

对照次数和写入量时见[准入与保存成本](../development/performance.md#准入与保存成本)。

### 换一个中断点

想看[插件接续](../plugins/usage.md#子调用和外部工作)拿到哪次保存的进度，在 JR 根目录调用[原单准备函数](../../workflows/support/orders.ts)。下面在第 1 页保存成功后中断；改成 `[1, 2]` 就会在两次保存后中断。

```sh
node --input-type=module -e '
import { prepareOrders, waitForReceipt } from "./workflows/support/orders.ts";
await using orders = await prepareOrders();
const { id, progress } = await orders.interrupt([1]);
const receipt = await orders.reopen(host => waitForReceipt(host, id));
console.log(progress, receipt, await orders.history());
'
```

对照中断前的进度、回执和[合成上游](../../workflows/support/persistence.mjs)的记录。两个输入的结果都可能是 `17`。看 `发` 的次数和 `查` 后的页码，才能区分是否重发、接续到了哪一页。例如 `发b;查17/1;` 表示发了一次单，随后续查 17 号单的第 1 页。

要试完成后再重启重放，从 `interrupt` 的返回值中一并取出 `request`，在上面的 JavaScript 末尾追加以下两行，对照两次的 `submissionId` 和累计记录：

```js
const replay = await orders.reopen(host => host.submit(id, request));
console.log(replay, await orders.history());
```

每个进程一次只准备一个现场。函数临时切换 `JR_HOME`，等插件保存并暂停后，在宿主正常关闭前复制检查点和增量。`reopen` 从副本打开进程内宿主，回调结束就关闭；`await using` 在退出作用域时还原环境并删除临时目录。这里模拟的是中断时的磁盘状态，真实服务的备份按[保存和恢复](../hosting/recovery.md#保存和恢复)操作。

## 何时另验内核

变更内核、更新 JR 的内核指针，或需要把问题定位到内核时，按[内核工作流](../../vendor/scheduler-core/workflows/README.md#组合与等待)选对应场景。例如资源映射看 `resources.ts`，排队准入看 `queue.ts`，互等看 `waiting.ts`。内核脚本在 **vendor/scheduler-core** 目录运行，内核本身无需安装依赖。以下 PowerShell 示例只验收队列：

```powershell
Push-Location vendor/scheduler-core
try { node workflows/queue.ts } finally { Pop-Location }
```

内核取票只证明已记为在途。回到 JR 根目录，用上面对应的宿主场景核对实际派发、回执和恢复。内核变更与 JR 指针更新分别记录结果。
