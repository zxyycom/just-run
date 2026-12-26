# 管理共享额度

先区分工作在哪里执行。**托管动作**由服务分配额度，管理员可以查池、调额或撤销一次动态等待。**外部程序**自行执行，受信管理程序用 [`lease` 申请和归还](#在外部进程执行只申请共享额度)。只想等业务结果时，用普通身份[查原批次](../requests/batches.md#根据回执继续)。

以下示例沿用[本机计数服务](../requests/batches.md#本机示例)的 `cpu` 池。先[核对管理权](management.md#检查目标服务)，其他实例替换连接参数。PowerShell 示例通过 [`--file -`](instances.md#管理输入和受限上报) 传对象。

## 查额度和等待

1. **查池**。执行 `global-jr service manage --config .local/service.yaml inspect`，对照 `limits`（容量）、`usage`（实际占用）和 `pausedLimits`（暂停分配的共享池）。只因余量不足可等归还。临时停发用 `pause-limit`，不是降到零。
2. **查调度记录**。`inspect.items` 按登记顺序列出调用和外部租约。按 `batchId`、`id`、`action` 和 `path` 核对，组合内部可能有独立子批。尝试顺序看[队列](queue.md#调整申请顺序)，业务状态看[批次回执](../requests/batches.md#根据回执继续)。
3. **查动态申请**。`items[].request` 只展示最近一次申请。`request.uses` 是换算后的目标用量，`request.deadline` 若存在是绝对截止时间（Unix 毫秒），暂停期间仍计时。初次派发和 `ctx.wait()` 不产生申请号。

`request.reason` 说明已登记的动态申请为什么停滞。它只反映已声明的资源关系，不能据此认定业务失败或资源已释放。

| 原因 | 先核对什么 |
| --- | --- |
| `paused` 暂停 | 检查申请、工作和相关池的暂停状态 |
| `external` 等待外部条件 | 查哪个持有者需要恢复或确认释放 |
| `deadlock` 资源互等 | 对照互等各方的占用和目标，检查是否刚降过额 |
| `blocked` 受牵连 | 沿短缺的池查上游。多人分持同一池时，诊断只报告能证实的互等组合 |

例如降额后 A、B 互等，C 只等 A，没人等 C。单独撤销 C 的等待解不开 A、B 的互等。这里的 `deadlock` 是对已有申请的诊断；[新申请因互等被拒](../../../execution/docs/context.md#排队与撤销)时不会登记。

### 撤销一次动态等待

对 `pending` 或 `paused` 的[动态申请](../../../execution/docs/context.md#排队与撤销)，把 `request.requestId` 作为 `cancel-usage` 的 `id`，不要填批次号或项名。操作只撤销等待，不停止动作、不强制归还。

返回的 `{id, status}` 中，`cancelled` 表示已撤销，`granted` 表示已获配，`exceeded` 表示已超限，`missing` 表示查不到此申请。再按原提交号查业务结果。

例如，要撤销的 `requestId` 为 `render-17`：

```powershell
@{id='render-17'} | ConvertTo-Json | global-jr service manage --config .local/service.yaml cancel-usage --file -
```

## 调额与暂停分配

| 目标 | `service manage` 操作与输入 | 生效范围 |
| --- | --- | --- |
| 预查调整 | `set-limit`，`{"name":"cpu","value":1,"dryRun":true}` | 返回现状和 `proposed`，不模拟派发 |
| 修改上限 | `set-limit`，`{"name":"cpu","value":1}` | 只能调整已有共享池，数值为非负安全整数。兼容写法 `limit` 和 `value` 二选一 |
| 暂停新增需求 | `pause-limit`，`{"name":"cpu"}` | 仍允许减少占用和归还 |
| 恢复分配 | `resume-limit`，`{"name":"cpu"}` | 扩容、恢复批次都不会自动解除池暂停 |

**降额不是暂停**。零容量拒绝新增正需求。降额后按申请进度判断：

- **已获配**：保留占用和运行身份，即使占用高于新上限也能减少或归还。
- **已登记用量，仍在排队**：超限的初次申请和动态申请即使已暂停也以超限结束，扩容不会恢复。动态申请失败保留原票的占用。
- **只有队列位置**：例如[待激活](../requests/batches.md#待激活)或等前置的项，等实际发起新申请时才按当时的容量检查。

先预查把 `cpu` 上限调成 1 的提议。核准影响后才去掉 `dryRun` 正式执行，再用 `inspect` 复核。

```powershell
@{name='cpu'; value=1; dryRun=$true} | ConvertTo-Json | global-jr service manage --config .local/service.yaml set-limit --file -
```

## 在外部进程执行，只申请共享额度

业务必须在本机程序内执行，又要和托管动作共用额度时，由受信管理程序调用 `global-jr service manage` 的 `lease` 操作或 `POST /manage/lease`。服务只管理额度，业务输入、执行和结果由调用方负责。托管动作由服务调度，无需另申请。

以下沿用[本机示例](../requests/batches.md#本机示例)的 `cpu` 池和[管理权限](management.md#检查目标服务)。申请前保存实例、唯一申请号 `id` 和占用者标识 `owner`。两项标识各为 1–128 个英文字母、数字、下划线、短横线或非首位的点。固定编号只用于一次隔离试跑。

1. **申请**：将下列对象保存为 `lease.json`。`uses` 至少列一个已有共享池，用量为正安全整数。

   ```json
   {"op":"acquire","id":"encode-001","owner":"video","uses":{"cpu":1}}
   ```

2. **核对**：执行 `global-jr service manage --config .local/service.yaml lease --file lease.json`。核对回包的 `id`、`owner` 和 `status`。

   后续操作用同一命令换文件，正文只传 `op`、`id`、`owner`，例如 `{"op":"query","id":"encode-001","owner":"video"}`。
3. **按状态处理**：只有 `granted` 才可开工。业务结束（含失败）后，确认执行方及其子进程实际用完资源，再用 `{"op":"release","id":"encode-001","owner":"video"}` 归还。

| `status` | 下一步 |
| --- | --- |
| `queued` | 用 `query` 查原号，放弃等待用 `cancel`。对排队项执行 `release` 仍返回 `queued` |
| `granted` | 已获配。`cancel` 返回此值说明撤销未生效；若决定不用，确认尚未使用后归还。重复查到获配不重复执行业务 |
| `cancelled`、`released` | 分别确认已撤销等待、已归还。重复归还仍返回 `released` |
| `exceeded` | 需求超限。首次申请即超限不登记；排队后因降额超限则保留终态 |
| `missing` | 原号无记录，核对实例和标识，不能据此认定已获配或已归还 |

已登记的申请同号同内容返回原状态，换占用者或更改需求报 409。

断线或进程退出不会自动归还；排队和未归还的占用都阻止[空闲退出](instances.md#显式开启空闲退出)。申请随实例状态保存，重启后核实新进程身份再查原号。管理员确认执行方及其子进程都已释放资源后可代为归还。
