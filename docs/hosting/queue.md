# 调整队列和激活批次

管理员先[核对目标服务和 `queueVersion`](management.md#检查目标服务)。以下用 A 表示已有批次，B 表示[待激活批次](batches.md#待激活)。命令示例使用 `--config .local/service.yaml`，请换成原服务的连接选项。

| 目标 | `service manage` 操作 | 要传的字段 |
| --- | --- | --- |
| 只调整申请的尝试次序 | [`reorder`](#调整申请顺序) | `revision`、`move` |
| 只放行 B | [`activate`](#激活待派发批次) | `batchId`、`submissionId` |
| 放行 B，同时调整次序 | [`activate`](#激活待派发批次) | `batchId`、`submissionId`、`revision`、`move` |
| 放行 B，让 A 的指定项等 B 全部结算 | [`activate` 插队](#插队激活) | `batchId`、`submissionId`、`revision`、`pause`；要同时改序再加 `move` |
| 放行 B，让不同提交的执行只等 B 中的指定项 | [指定解除条件](#指定解除条件) | `batchId`、`submissionId`、`revision`、`hold`；可加 `move` |

**改序只改变尝试次序**。队首受阻时，后面的申请仍可先获配；在途工作不受抢占。要在同一批内等指定项成功或结束，提交时声明[前置关系](../execution/scheduling.md#同批前置关系)。跨批操作可跟着[两批计数示例](#试跑改序和等待)试跑。

## 调整申请顺序

`reorder` 可在同一批内移动申请，也可以跨批移动。`activate` 中的 `move` 遵循相同规则。

1. **查队列**。从同一次 `inspect` 取 `queue.revision` 和 `queue.entries`。按 `ref.batchId`、`ref.submissionId` 和 `ref.id` 核对[批次回执](batches.md#根据回执继续)的提交号、接管身份和项名。
2. **写移动步骤**。`move` 是非空数组。每步用 `target` 指定申请，另选 `before` 或 `after` 指定锚点，把申请紧挨着放在锚点之前或之后。两处都复制条目的完整 `ref` 对象。按数组顺序移动，每个目标只能选一次，其余申请相对顺序不变。最终顺序中，仍在队的初次申请须排在其前置项之后。
3. **选定移动范围**。默认还要求目标和锚点的来源执行仍在等待。若原执行已退出，但其他执行仍在等这份共享申请，须在 `move` 同级显式写入 `"queueVersion": 2`，按仍在队的申请移动。两种方式都用队列中的原 `ref`，不能换成其他等待者。
4. **提交**。将 `revision`、`move` 和选用的 `queueVersion` 保存为 `move.json`，执行 `global-jr service manage --config .local/service.yaml reorder --file move.json`，在返回的管理视图中核对新顺序。若要同时放行 B，把这些字段交给下节的 `activate` 一次提交。

| `queue.entries` 中的条目 | 如何选目标和锚点 |
| --- | --- |
| `ref.kind: "start"` | 初次申请。等激活或前置时已有位置，可能还没有[调用记录](limits.md#查额度和等待)。复用仍在排队的同键调用时只保留原调用的位置，等待它的后继仍受前置约束 |
| `ref.kind: "usage"` | [运行中申请额度](../plugins/usage.md#排队与撤销)。保留 `ref` 中的执行号 `run` 和申请号 `requestId`。下一次申请会取得新位置 |
| 没有 `ref` | 嵌套调用、组合子批和外部租约等仅供查看，不能作为目标或锚点 |

`status`（`pending` 或 `paused`）和 `reasons` 描述申请，放行与暂停来源看[批次回执](batches.md#根据回执继续)。例如，申请为 `pending` 时，批次仍可能待激活；`condition` 原因中的 `awaiting-call` 表示尚未绑定实际调用，`delivery` 表示[原执行尚未接回动态申请](recovery.md#中断后核对)。

## 激活待派发批次

1. 查 B 的[原回执](batches.md#待激活)，核对 `submissionId` 与提交时一致、`activation.status` 仍为 `held`。将 `{"batchId":"B","submissionId":"替换为原回执中的值"}` 保存为 `intent.json`。
2. 只放行时就用这两个字段。要同时改序或[暂停旧项](#插队激活)，加入本次 `inspect` 的 `queue.revision`（字段名 `revision`），再选 `move`、`pause` 或 [`hold`](#指定解除条件)。两种等待不能并用，都可配合 `move`。保留完整文件，便于[核对或重放](#处理拒绝或回包丢失)。
3. 执行 `global-jr service manage --config .local/service.yaml activate --file intent.json`。服务核实原绑定仍可用且获准启动，校验并保存整份请求后才派发。返回 **B 的回执**：核对 `id`、`submissionId` 和 `activation.status: "active"`。其他暂停和额度限制仍生效。

组合激活返回的 `activation.queueRevision` 记录激活生效时的修订。下次新操作要重新查队列。

## 插队激活

在 B 的激活请求中加入 `revision` 和 `pause`。例如，`pause` 的值为 `{"batchId":"A","submissionId":"替换为A的接管身份","items":["second"]}`，就让 A 的 `second` 等 B 全部结算。按以下条件选择暂停范围：

- **批次**：A 已按普通方式提交或已激活。按 A 的回执填写两个标识和非空、不重复的顶层项名列表 `items`。
- **项**：可选尚未开始调用（含等前置）、初次申请仍在排队的项。运行中的根调用须有已接回且仍在等待的动态申请。正在异步求键而尚无根票、停止中、已结算或结果未确认的项不能选。
- **占用**：宿主检查受影响的运行票，包括嵌套调用、关联组合子批和共享等待位置。只要其中一张票仍占用额度就拒绝整份请求，即使根票没有占用、B 用的是其他池。

暂停只限制所选位置的新派发和新增占用，在途工作可继续和归还额度。[共享调用](../plugins/binding.md#嵌套调用与复用)仍可为其他未暂停的等待者执行。服务在 B 全部结算后自动解除这次暂停，按[两批回执核对回接](batches.md#插队后核对回接)。

## 指定解除条件

紧急计算 main 和报表 report 一起提交待激活，report 观察 main。确认 `health` 返回 `executionControl: 1` 和 `queueVersion: 2`。若旧计算只需要等 main，就用 `hold` **代替** `pause`。分别从原回执复制[执行引用](executions.md)，不要填项名或任务身份。将下面的值和队列修订换成实际内容，再按[激活步骤](#激活待派发批次)提交。没有 `move` 时，请求中不传 `queueVersion`。

```json
{
  "batchId": "B",
  "submissionId": "替换为B的接管身份",
  "revision": 12,
  "hold": {
    "executionIds": ["旧计算的executionId"],
    "until": ["B中main的executionId"]
  }
}
```

两份名单都要非空且不重复。`executionIds` 可跨原提交，仍须满足[插队对象和占用检查](#插队激活)。`until` 只能选本次激活的执行。激活、等待和可选的改序共同生效；等待本身不改变队序。

按[回执核对回接](batches.md#插队后核对回接)。上例中 main 缺资源时旧计算不能单独启动；main 确认结束，`activation.hold.status` 就转为 `released`，不等 report，也不解除其他暂停。如果两者共享同一次实际工作，main 仍能让它执行，旧计算也可能收到共享结果。

## 处理拒绝或回包丢失

| 情况 | 下一步 |
| --- | --- |
| 400 参数错误 | 按[操作表](#调整队列和激活批次)核对必填字段、数组和 `ref`。只放行时不传 `revision`；`queueVersion` 只接受与 `move` 一起传的数字 `2` |
| 403 无管理权，或 404 找不到批次或项 | 核对身份、原服务和项名 |
| 409 冲突 | 重新查回执和队列。修订过期、申请失效、越过前置、次序未变或暂停范围不合法都会被拒绝。激活还要核对接管身份、停止记录和授权。校验失败时整单不生效，不自动替换修订重试 |
| 断流、超时或保存未确认 | 先按原号核对接管身份和最新队列。单独改序须重新判断是否仍要移动；存储故障按[中断后核对](recovery.md#中断后核对)处理 |

`activate` 按整份请求查重，`activation.intentDigest` 标识生效的请求。按原内容重放（含原修订，忽略对象键顺序，保留数组顺序）只返回当前回执，不覆盖后续改序。改变已生效的请求报 409，包括给原先省略版本的 `move` 补写 `queueVersion`。

## 试跑改序和等待

本例把 B 移到 A 前面，但只让 A 的 `second` 等 B 结算。为了在计数结束前看到队列，示例会临时暂停整个 CPU 池。只在自己启动的空白[本机计数服务](batches.md#本机示例)上试跑，准备好 `examples/batch.yaml`，确认 A、B 未用过并[核对管理能力](management.md#检查目标服务)。将 `{"name":"cpu"}` 保存为 `cpu.json`。

```powershell
global-jr service manage --config .local/service.yaml pause-limit --file cpu.json
global-jr batch submit --config .local/service.yaml --id A examples/batch.yaml
global-jr batch submit --config .local/service.yaml --held --id B count hello
global-jr service manage --config .local/service.yaml inspect
```

保存两份提交回执。确认 `queue.entries` 依次是 A 的 `first`、`second` 和 B 的 `default`。把下例的 `3` 换成实际 `queue.revision`，按回执替换两批的 `submissionId`；`target` 和 `before` 的值分别复制 B 的 `default`、A 的 `first` 的完整 `ref` 对象，保存为 `intent.json`：

```json
{
  "batchId": "B", "submissionId": "B的接管身份", "revision": 3,
  "move": [{
    "target": {"kind":"start","batchId":"B","id":"default","submissionId":"B的接管身份","key":"B的原位置"},
    "before": {"kind":"start","batchId":"A","id":"first","submissionId":"A的接管身份","key":"A的原位置"}
  }],
  "pause": {"batchId": "A", "submissionId": "A的接管身份", "items": ["second"]}
}
```

```powershell
global-jr service manage --config .local/service.yaml activate --file intent.json
global-jr service manage --config .local/service.yaml inspect
global-jr batch status --config .local/service.yaml A
```

核对 B 的 `activation.pause.status` 为 `waiting`，队列中 B 在 A 前，A 只有 `second` 的 `pausedBy` 含 B。恢复示例池，再查两批：

```powershell
global-jr service manage --config .local/service.yaml resume-limit --file cpu.json
global-jr batch wait --config .local/service.yaml B
global-jr batch wait --config .local/service.yaml A
```

两批都应完成。若 `wait` 先返回了暂停，稍后按原号再查。确认 B 的 `activation.pause.status` 为 `released`，A 的 `second` 不再带 B，结果为 6。试完用 `global-jr service shutdown --config .local/service.yaml` 关停自己的示例服务。
