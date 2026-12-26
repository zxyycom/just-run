# 按执行查询、暂停、停止和重跑

用 `global-jr execution` 在同一服务内选择一项或多项，可以跨提交。操作整批或其中一项，也可用 [`global-jr batch`](batches.md#暂停停止和重跑)。两者都可用普通用户身份；[改序和插队](../operations/queue.md)由管理员操作。

## 从提交回执选目标

1. 沿用[原服务和凭据](batches.md#准备与连接)探活，例如 `global-jr service health --config .local/service.yaml --connect-only`。核对进程身份和 `executionControl: 1`。缺少这项能力时停止，拆成多次操作可能只改了一部分。
2. [按提交号查原单](batches.md#根据回执继续)，核对 `submissionId`。从各自的 `items` 里按项名 `id` 找到目标，复制 `executionId`。选择须非空且不重复。

用 `taskId` 识别同一任务。重跑保留它，另给新的 `executionId`；接续中断的执行则两者都不变。独立创建的任务即使同名、同输入或共享调用，也有各自的 `taskId`。

## 一次选择多项执行

例如，A、B 都在等额度，先暂停两项，再单独恢复 A。用 PowerShell 把占位值换成执行号。每次控制前选定并保存唯一的**操作号**（例中为 `pause-1` 和 `resume-1`）：用 1 至 128 位英文字母、数字、`-`、`_` 或非首位的点。

```powershell
$a = "替换为A的executionId"
$b = "替换为B的executionId"
global-jr execution query --config .local/service.yaml $a $b
global-jr execution control --config .local/service.yaml pause-1 pause $a $b
global-jr execution control --config .local/service.yaml resume-1 resume $a
global-jr execution status --config .local/service.yaml pause-1
```

`query` 返回 `{items}`，`control` 和 `status` 返回 `{id, op, items}`，顶层 `id` 是操作号。`items` 按选择顺序列出[当前状态](batches.md#逐项判断结果)和所属的 `batchId`、`submissionId`。

例如，上面恢复了 A，再查 `pause-1` 看到的是此时的状态。若额度仍不足且无其他暂停，A 应为 `queued`、B 为 `paused`。

服务先校验整个选择，一项不符合条件就拒绝整次操作。受理后逐项核对结果：

| 动作 | 选择条件和效果 |
| --- | --- |
| `pause`、`resume` | 选择未结算、未在停止且非 `unconfirmed` 的执行。与 [`batch` 单项暂停和恢复](batches.md#暂停停止和重跑)操作同一项手动暂停；恢复一项不解除整批暂停、待激活、插队等待或池暂停 |
| `stop` | 选择未结算且未在停止的执行。前置和后继都要停时一起选，避免后继先因前置失败而被阻断。只有 `cancelled` 才确认已取消；`unconfirmed` 须[核对原单](../operations/recovery.md#中断后核对) |
| `rerun` | 确认允许再次外发，按[重跑条件](batches.md#暂停停止和重跑)选已结算的执行。选齐原单中的直接和间接前置，包括 `dependsOn` 和 `observes`，即使已成功 |

重跑时，每份原单各生成一份新批次，保留原额度约束和所选项间的关系。回执按输入顺序返回对应的**新执行**，即使各批的执行号交错排列。

## 丢失回包和清理

回包丢失先用 `execution status 操作号` 续查。记录保留期间，用原操作号、原动作和原顺序的执行号重放只返回当前回执；更改内容或顺序报 409。

[清理批次](../operations/management.md#清理记录和关停服务)前先保存需要的结果。清理后的续查取决于哪些执行还在：

| 操作 | 仍能查到什么 |
| --- | --- |
| 暂停、恢复、停止 | 所选执行全部保留时可查；缺一项就移除操作记录 |
| 重跑 | 新执行全部保留时可查，即使原单已清理。若新执行有缺失，原执行齐全时报 410，原执行也有缺失时移除操作记录 |

操作记录不存在时续查报 404。查不到记录、断流或保存失败都不能证明服务从未受理，勿换号重跑来探测。

## 程序入口

下表的 `id` 是操作号，HTTP 正文用 JSON。方法属于[源码客户端](../../client.ts)和[进程内宿主](../../host/host.ts)。随版动作沿用[服务项目别名 `svc` 和连接参数](actions.md)。

| 用途 | HTTP | 方法 | 随版动作和输入 |
| --- | --- | --- | --- |
| 查询执行 | `POST /executions/query`，正文 `{executionIds}` | `queryExecutions(executionIds)` | `$svc.queryExecutions`，传 `executionIds` |
| 控制 | `PUT /controls/{id}`，正文 `{op, executionIds}` | `controlExecutions({id, op, executionIds})` | `$svc.controlExecutions`，传 `id`、`op`、`executionIds` |
| 续查控制 | `GET /controls/{id}` | `queryControl(id)` | `$svc.queryControl`，传 `id` |

[Node 包](../../../runtime/README.md#中断与关闭)和 [Python、Rust 客户端](../clients/python-rust.md#跨进程继续)可从作业回执读取执行号。要控制这些执行，用上面的命令或接口。
