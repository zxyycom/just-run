# 选择执行、暂停和重跑

要暂停两个不同提交里的任务，取各自回执中的 `executionId`，交给一次 `execution control`。要把重跑结果归到原任务，比较 `taskId`。普通用户可在[同一服务的授权范围](batches.md#准备与连接)内操作；[改序或插队](queue.md)仍需管理权限。

## 从提交回执选目标

按原方式[提交一项或多项](batches.md#提交新批次)，保存服务地址和提交号。先用 `global-jr service health` 核对服务及 `executionControl: 1`。能力不匹配时不要改成逐项发请求，部分操作先成功可能改变其他项的结果。

| 想做什么 | 读取哪个字段 |
| --- | --- |
| 查原单、确认仍是那一次接管 | 顶层 `id` 是提交号，`submissionId` 是接管身份。清理后重新使用提交号会换接管身份 |
| 找第二个镜头 | 在这份提交里按 `items[].id` 找项，再保存其 `taskId`、`executionId` |
| 对照重跑前后结果 | 同一个 `taskId`、不同 `executionId`。中断后接续原执行，两者都不变。独立创建的同名、同输入项不会合并身份 |
| 查一次控制是否已受理 | 用调用前自行选定的操作号查 `execution status`，不要把操作号当作提交号或执行引用 |

## 一次选择多项执行

假设 A、B 是两个仍在等待的执行。把占位值换成回执里的执行引用，选用[原服务的连接选项](batches.md#准备与连接)。以下使用 PowerShell，操作号只供示例，实际使用时每个新动作先选定并保存一个新号。

```powershell
$a = "替换为A的executionId"
$b = "替换为B的executionId"
global-jr execution query --config .local/service.yaml $a $b
global-jr execution control --config .local/service.yaml pause-1 pause $a $b
global-jr execution control --config .local/service.yaml resume-1 resume $a
global-jr execution status --config .local/service.yaml pause-1
```

选择必须非空、无重复。服务先核对整体，选错一个执行时不会先修改其他执行。回执的 `items` 按输入顺序列出直接操作的项，附带对应的 `batchId` 与 `submissionId`，不是每份原单的全部内容。

- `pause` 阻止所选执行发起新工作或新增占用；不抢占已有资源，也不阻止共享工作为其他等待者完成。上例中的 `resume` 只解除 A 的手动暂停，B 不变。整单暂停、待激活、插队等待或池暂停仍须分别解除。
- `stop` 一次声明全部要停止的目标。若前置和后继都要停，一起选择，避免先让后继因为前置失败而被阻断。保存意向不代表取消成功；有 `unconfirmed` 时按[原单核对](recovery.md#中断后核对)。
- `rerun` 只针对已结算、允许重新执行且仍可使用原绑定的工作。选择须包含所需前置，服务不擅自补跑。按返回的新 `executionId` 查这次执行；其他执行的手动暂停不会自动选中它。

## 丢失回包和清理

先用原操作号续查。记录保留期间，按同一操作号、同一动作和相同顺序的执行列表重放，不会再次应用操作；改动内容冲突。回执显示的是这些执行的**当前状态**，因此重查 `pause-1` 不会把已恢复的 A 再暂停。

清理会缩短可续查的期限。保留原始和重跑回执中仍需使用的标识，先完成[核对再清理](management.md#清理记录和关停服务)。查不到记录、重跑结果已清理、断流或存储故障都不能证明从未受理；不要换号重跑来探测。

## 程序入口

连接要求沿用[原服务](batches.md#准备与连接)。表中 `id` 都是操作号，HTTP 使用 JSON 正文。随版动作示例沿用[服务项目别名 svc](batches.md#用动作提交和查询)，另传 `config` 或 `connect` 和需要的 `tokenEnv`。

| 用途 | HTTP | 源码客户端或进程内宿主 | 随版动作和输入 |
| --- | --- | --- | --- |
| 控制 | `PUT /controls/{id}`，正文 `{op, executionIds}` | `controlExecutions({id, op, executionIds})` | `$svc.controlExecutions`，传 `id`、`op`、`executionIds` |
| 续查控制 | `GET /controls/{id}` | `queryControl(id)` | `$svc.queryControl`，传 `id` |
| 查询指定执行 | `POST /executions/query`，正文 `{executionIds}` | `queryExecutions(executionIds)` | `$svc.queryExecutions`，传 `executionIds` |
