# 选择执行、暂停和重跑

要暂停两个不同提交里的任务，取各自回执中的 `executionId`，交给一次 `execution control`。要把重跑结果归到原任务，比较 `taskId`。普通用户可在[同一服务的授权范围](batches.md#准备与连接)内操作；[改序或插队](queue.md)仍需管理权限。

## 从提交回执选目标

按原方式[提交一项或多项](batches.md#提交新批次)，保存服务地址和提交号。用原连接选项探活，例如 `global-jr service health --config .local/service.yaml --connect-only`。核对进程身份和 `executionControl: 1`；仅有 `version: 1` 不代表支持执行控制。能力不匹配时停止，不要拆成逐项操作，以免只改了一部分。

| 想做什么 | 读取哪个字段 |
| --- | --- |
| 查原单、确认仍是那一次接管 | 顶层 `id` 是提交号，`submissionId` 是接管身份。清理后重新使用提交号会换接管身份 |
| 找第二个镜头 | 在这份提交里按 `items[].id` 找项，再保存其 `taskId`、`executionId` |
| 对照重跑前后结果 | 同一个 `taskId`、不同 `executionId`。中断后接续原执行，两者都不变。独立创建的同名、同输入项不会合并身份 |
| 查一次控制是否已受理 | 用调用前自行选定的操作号查 `execution status`，不要把操作号当作提交号或执行引用 |

## 一次选择多项执行

假设 A、B 是两个仍在等待的执行。把占位值换成回执里的执行引用，选用[原服务的连接选项](batches.md#准备与连接)。以下使用 PowerShell。每次新操作都先选定并保存新操作号，使用 1 至 128 位英文字母、数字、`-`、`_` 或非首位的点。

```powershell
$a = "替换为A的executionId"
$b = "替换为B的executionId"
global-jr execution query --config .local/service.yaml $a $b
global-jr execution control --config .local/service.yaml pause-1 pause $a $b
global-jr execution control --config .local/service.yaml resume-1 resume $a
global-jr execution status --config .local/service.yaml pause-1
```

选择必须非空、无重复。服务先核对整体，选错一个执行时不会先修改其他执行。`query` 返回 `{items}`，`control` 和 `status` 返回 `{id, op, items}`，这里的顶层 `id` 是操作号。`items` 按输入顺序逐项返回执行及其 `batchId`、`submissionId`，重跑时返回对应的**新执行**。

- `pause`、`resume` 用于尚未结算、未在停止且无需核对结果的执行。暂停阻止新派发和新增占用，不抢占资源，也不阻止共享工作为其他等待者完成。上例只恢复 A 的手动暂停，等同于对 A 做[单项恢复](batches.md#暂停停止和重跑)。B 的暂停、整批暂停、待激活、插队等待和池暂停都不受影响。
- `stop` 选择未结算、未在停止的执行。若前置和后继都要停，一起选择，避免后继先因前置失败而被阻断。保存意向不代表取消成功；有 `unconfirmed` 时按[原单核对](recovery.md#中断后核对)。
- `rerun` 只用于已结算、允许再次外发且原绑定仍获授权可用的工作。[未激活的计划](batches.md#待激活)不能重跑。把每项在原单中直接和间接的 `dependsOn`、`observes` 前置都选上，即使它们已成功。每份原单各生成一份新批次，保留原额度约束和所选项间的关系。根调用重新执行，子调用仍可按键复用。

## 丢失回包和清理

先用原操作号续查。记录保留期间，按同一操作号、同一动作和相同顺序的执行列表重放，不会再次应用操作；改动内容或顺序报 409。回执显示的是这些执行的**当前状态**，因此重查 `pause-1` 不会把已恢复的 A 再暂停。

先[核对再清理](management.md#清理记录和关停服务)。普通控制须保留所有选中的执行才能续查。重跑只要新执行全部保留，原单清理后仍可续查；原执行齐全但新执行已缺失时返回 410，不会补跑。操作记录不存在时续查返回 404。查不到记录、断流或存储故障都不能证明从未受理，不要换号重跑来探测。

## 程序入口

连接要求沿用[原服务](batches.md#准备与连接)。表中 `id` 都是操作号，HTTP 使用 JSON 正文。随版动作示例沿用[服务项目别名 svc](batches.md#用动作提交和查询)，另传 `config` 或 `connect` 和需要的 `tokenEnv`。

| 用途 | HTTP | 源码客户端或进程内宿主 | 随版动作和输入 |
| --- | --- | --- | --- |
| 控制 | `PUT /controls/{id}`，正文 `{op, executionIds}` | `controlExecutions({id, op, executionIds})` | `$svc.controlExecutions`，传 `id`、`op`、`executionIds` |
| 续查控制 | `GET /controls/{id}` | `queryControl(id)` | `$svc.queryControl`，传 `id` |
| 查询指定执行 | `POST /executions/query`，正文 `{executionIds}` | `queryExecutions(executionIds)` | `$svc.queryExecutions`，传 `executionIds` |

表中的程序方法属于[源码客户端](../../src/client.ts)和[宿主](../../src/host.ts)。[Node 包](../../packages/runtime/README.md)与 [Python、Rust 客户端](../service/clients.md#跨进程继续)能从作业回执读取执行身份，不提供这三个方法。
