# 调整队列和激活批次

管理员先[核对目标服务和操作能力](management.md#检查目标服务)。以下用 A 表示已有批次，B 表示[待激活批次](../requests/batches.md#待激活)。命令示例使用 `--config .local/service.yaml`，请换成原服务的连接选项。

| 目标 | `service manage` 操作 | 要传的字段 |
| --- | --- | --- |
| 只调整申请的尝试次序 | [`reorder`](#调整申请顺序) | `revision`、`move` |
| 只放行 B | [`activate`](#激活待派发批次) | `batchId`、`submissionId` |
| 放行 B，同时调整次序 | [`activate`](#激活待派发批次) | `batchId`、`submissionId`、`revision`、`move` |
| 放行 B，让 A 的指定项等 B 全部结算 | [`activate` 插队](#插队激活) | `batchId`、`submissionId`、`revision`、`pause`；要同时改序再加 `move` |
| 放行 B，让旧执行等 B 中的指定项结算 | [`activate` 指定解除条件](#指定解除条件) | `batchId`、`submissionId`、`revision`、`hold`；可加 `move` |

**改序只改变尝试次序**。队首受阻时，后面的申请仍可先获配；在途工作不受抢占。要在同一批内等指定项成功或结束，提交时声明[前置关系](../../../execution/docs/scheduling.md#同批前置关系)。跨批操作可跟着[两批计数示例](#试跑改序和等待)试跑。

## 调整申请顺序

`reorder` 可在同一批内移动申请，也可以跨批移动。`activate` 中的 `move` 遵循相同规则。

1. **查队列**。从同一次 `inspect` 取 `queue.revision` 和 `queue.entries`。按 `ref.batchId`、`ref.submissionId` 和 `ref.id` 核对[批次回执](../requests/batches.md#根据回执继续)的提交号、接管身份和项名。
2. **写移动步骤**。`move` 是非空数组。每步用 `target` 指定申请，另选 `before` 或 `after` 指定锚点，把申请紧挨着放在锚点之前或之后。两处都复制条目的完整 `ref` 对象。按数组顺序移动，每个目标只能选一次，其余申请相对顺序不变。

   最终顺序中，仍在队的初次申请须排在其前置项之后。
3. **选定移动范围**。默认要求目标和锚点的来源执行仍在等待。若只要申请仍在队就可移动，在 `move` 同级传 `"queueVersion": 2`。例如，共享申请的首个等待者已退出，移动时须用此选项并保留原 `ref`。
4. **提交**。将 `revision`、`move` 和选用的 `queueVersion` 保存为 `move.json`。
   - 只改序：执行 `global-jr service manage --config .local/service.yaml reorder --file move.json`，在返回的管理视图中核对新顺序。
   - 同时放行 B：把这些字段交给下节的 `activate` 一次提交。

| `queue.entries` 中的条目 | 如何选目标和锚点 |
| --- | --- |
| `ref.kind: "start"` | 初次申请。等激活或前置时已有位置，可能还没有[调用记录](limits.md#查额度和等待)。复用仍在排队的同键调用时只保留原调用的位置，等待它的后继仍受前置约束 |
| `ref.kind: "usage"` | [运行中申请额度](../../../execution/docs/context.md#排队与撤销)。保留原票的 `run` 和申请号 `requestId`。下一次申请会取得新位置 |
| 没有 `ref` | 嵌套调用、组合子批和外部租约等仅供查看，不能作为目标或锚点 |

`status`（`pending` 或 `paused`）和 `reasons` 描述申请，放行与暂停来源看[批次回执](../requests/batches.md#根据回执继续)。例如，申请为 `pending` 时，批次仍可能待激活；`condition` 原因中的 `awaiting-call` 表示尚未绑定实际调用，`delivery` 表示[原执行尚未接回动态申请](recovery.md#中断后核对)。

## 激活待派发批次

1. 查 B 的[原回执](../requests/batches.md#待激活)，核对 `submissionId` 与提交时一致、`activation.status` 仍为 `held`。将 `{"batchId":"B","submissionId":"替换为原回执中的值"}` 保存为 `intent.json`。
2. 只放行时就用这两个字段。若要同时[改序](#调整申请顺序)或[暂停旧项](#插队激活)，按[操作表](#调整队列和激活批次)补齐字段，`revision` 取本次 `inspect` 的 `queue.revision`。保留完整文件，便于[核对或重放](#处理拒绝或回包丢失)。
3. 执行 `global-jr service manage --config .local/service.yaml activate --file intent.json`。服务核实原绑定仍可用且获准启动，校验并保存整份请求后才派发。

   返回 **B 的回执**：核对 `id`、`submissionId` 和 `activation.status: "active"`。其他暂停和额度限制仍生效。

组合激活返回的 `activation.queueRevision` 记录激活生效时的修订。下次新操作要重新查队列。

## 插队激活

在 B 的激活请求中选择一种等待方式。两者都须传 `revision`，只有另加 `move` 才改序。

- **等 B 全部结算**：用 `pause` 选择一个旧批次的顶层项。按原回执填批次身份和非空、不重复的项名列表，例如 `{"batchId":"A","submissionId":"替换为A的接管身份","items":["second"]}`。
- **等 B 中的指定执行结算**：用 [`hold`](#指定解除条件) 按执行号选择旧项，可以跨多个旧批次。

两种方式对旧项做相同检查。一项不符，整份激活请求都会被拒绝：

- **批次**：旧项来自普通提交或已激活的批次。
- **等待状态**：旧项须有自己的排队位置，尚未开始调用（含等前置）或仍等初次获配。运行中的根调用须有已接回且仍在等待的动态申请。仅等共享结果而无独立申请、异步求键中尚无根票、停止中、已结算或结果未确认的项不能选。
- **占用**：受影响的在途调用都须零占用，包括嵌套调用、关联组合子批和共享调用。即使 B 用的是其他池也要检查。

等待只限制旧项的新派发和新增占用。在途工作可继续，旧项也能收到其他等待者促成的[共享调用](../../../actions/docs/binding.md#嵌套调用与复用)结果。解除条件满足后，按[新旧批次回执核对回接](../requests/batches.md#插队后核对回接)。

### 指定解除条件

例如，B 包含紧急计算 `main` 和报表 `report`。要让旧计算只等 `main`，先核对 [`hold` 所需的服务能力](management.md#检查目标服务)，再从各批回执复制[执行号](../requests/executions.md#从提交回执选目标)：

- `executionIds` 列出要暂停的[旧执行](#插队激活)。
- `until` 列出 B 中须等到全部结算的执行。

两份名单均须非空且各自不重复。替换以下示例中的身份和队列修订，按[激活步骤](#激活待派发批次)提交：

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

`main` 缺资源时，旧计算不能抢先启动。`main` 结算后，即使 `report` 仍在排队，B 的 `activation.hold.status` 也应为 `released`。

## 处理拒绝或回包丢失

| 情况 | 下一步 |
| --- | --- |
| 400 参数错误 | 按[操作表](#调整队列和激活批次)核对必填字段、数组和 `ref`。只放行时不传 `revision`；`queueVersion` 只接受与 `move` 一起传的数字 `2` |
| 403 无管理权，或 404 找不到目标 | 核对权限、原服务和回执中的提交号、项名或执行号 |
| 409 冲突 | 重新查回执和队列。修订过期、申请失效、越过前置、次序未变或暂停范围不合法都会被拒绝。激活还要核对接管身份、停止记录和授权。校验失败时整单不生效，不自动替换修订重试 |
| 断流、超时或保存未确认 | 先按原号核对接管身份和最新队列。单独改序须重新判断是否仍要移动；存储故障按[中断后核对](recovery.md#中断后核对)处理 |

`activate` 按整份请求查重，`activation.intentDigest` 标识生效的请求。按原内容重放（含原修订，忽略对象键顺序，保留数组顺序）只返回当前回执，不覆盖后续改序。改变已生效的请求报 409，包括给原先省略版本的 `move` 补写 `queueVersion`。

## 试跑改序和等待

本例把 B 移到 A 前面，但只让 A 的 `second` 等 B 结算。为了在计数结束前看到队列，示例会临时暂停整个 CPU 池。
只在自己启动的空白[本机计数服务](../requests/batches.md#本机示例)上试跑，准备好 `examples/batch.yaml`，确认 A、B 未用过并[核对管理能力](management.md#检查目标服务)。将 `{"name":"cpu"}` 保存为 `cpu.json`。

```powershell
global-jr service manage --config .local/service.yaml pause-limit --file cpu.json
global-jr batch submit --config .local/service.yaml --id A examples/batch.yaml
global-jr batch submit --config .local/service.yaml --held --id B count hello
global-jr service manage --config .local/service.yaml inspect
```

保存两份提交回执。确认 `queue.entries` 依次是 A 的 `first`、`second` 和 B 的 `default`。

### 插队并确认等待解除

把下例的 `3` 换成实际 `queue.revision`，按回执替换两批的 `submissionId`；`target` 和 `before` 的值分别复制 B 的 `default`、A 的 `first` 的完整 `ref` 对象，保存为 `intent.json`：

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

两批都应完成。若 `wait` 先返回了暂停，稍后按原号再查。确认 B 的 `activation.pause.status` 为 `released`，A 的 `second` 不再带 B，结果为 6。

若要继续试其他操作，保持服务运行。全部试完后按[本机示例](../requests/batches.md#本机示例)核对进程身份并关停自己的服务。
