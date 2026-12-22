# 管理动作额度与外部工作

先用[环境的 `limits` 和动作的 `uses`](../execution/requests.md#调度)安排初始占用。执行途中需要换资源时，选[立即尝试或排队](#占用失败与接续)。向外部系统发起工作时，还要[保存进度](#子调用和外部工作)并[报告依赖故障](#插件如何报告故障)。

## 占用、失败与接续

额度接口只在受调度的动作执行期间可用，求键阶段不可用。调整时按逻辑池名提交**完整目标用量**，不手动展开[组合资源](../execution/scheduling.md#组合资源)。

例如已持有 1 份 CPU，要再用 1 份 GPU，目标写 `{cpu: 1, gpu: 1}`；只写 `{gpu: 1}` 表示同时归还 CPU，`{}` 归还全部。

换算后只检查净增加的池：目标总量不能超过容量，增加量不能超过可用余量。整次获配才替换，被拒保留原占用。只需减少或归还用 `ctx.setUsage`，降额或暂停也可以归还。

| 需要什么 | 调用与结果 |
| --- | --- |
| 有余量就用，否则改方案 | `ctx.setUsage(target)` 同步尝试，不入队。先满足本轮能获配的排队项，再用余量。检查返回值的 `ok`；失败时 `exceeded` 表示超限，`paused` 表示暂停，`reasons` 按 `scope` 区分共享池 `shared` 和批内池 `batch` |
| 自己决定何时重试 | 立即尝试未获配时可用 `await ctx.wait()` 等变化通知。它不预留额度，返回后仍须重试；超限时不要循环等归还 |
| 获配后再继续 | `await ctx.requestUsage(target, {id, timeoutMs: 30000})` 与初次派发一起排队。成功返回时已经记账，不要再调一次 `setUsage` |
| 只撤销本票的等待 | `ctx.cancelUsage(id)`，或在申请选项中传独立的 `signal`，事件发生时中止该信号。撤销等待不停止动作，也不归还原占用 |

## 排队与撤销

- **申请编号**：`id` 是同一调度器内唯一、无首尾空白的非空字符串。每次新申请用新号，例如 `const id = crypto.randomUUID()`，不要用固定的项名。每个调用的调度票最多挂一份申请，未决时先撤销或等它结束，再改用量。

- **排队位置**：新申请与初次派发共用队列，按本次登记排尾，不继承原票位置。暂时不够整份的余量不为大额申请预留。托管时，管理员可[移动有 `ref` 的申请](../hosting/management.md#跨批调整派发顺序)，原票、申请号、已持有的用量和截止时间不变。

- **时限**：省略 `timeoutMs` 不设截止时间；填 `0` 到 `2147483647` 的整数毫秒，0 表示立即到期，不是立即尝试。暂停期间继续计时。超时与信号、手动撤销一样返回撤销错误；正在等待的动作可用 `error.cause?.name === "TimeoutError"` 识别计时器超时，重启后不要依赖该原因。

- **判断结果**：排队被拒或撤销时看异常的 `code`：`exceeded` 超限，`deadlock` 新申请导致资源互等，`cancelled` 撤销。参数或编号错误另行抛错。撤销与获配以先提交者为准；`cancelUsage` 返回 `cancelled`、`granted`、`exceeded` 或 `missing`（本票无此记录）。返回 `granted` 时已获配，按实际使用情况归还。

- **托管接续**：申请前用 `await ctx.save(progress)` 保存编号、目标和业务进度。`resume` 用原编号和目标接回同一申请，沿用已记录的绝对截止时间，不重扣已获配的份额。接续时按需重新绑定事件信号。管理员可[查申请和撤销等待](../hosting/limits.md#查额度和等待)。

## 子调用和外部工作

- **等待子调用**：若子调用也需要父调用持有的唯一名额，父调用先用 `ctx.setUsage({})` 让出，再调用子项。其他任务也可能先取得名额。父调用继续使用该资源前须重新申请。

- **报告与保存**：`ctx.report(value)` 替换最近一次公开进度。用 `await ctx.save(progress)` 单独保存非 `null` 的私有接续信息，供 `resume(progress, ctx)` 按原身份续办，原输入在 `ctx.input`。涉及外发时，发送前保存尝试身份和意图。若上游返回任务号，再保存该号码，供接续时查原单。分阶段释放额度见 [Generate 示例](../../examples/generate/README.md#按阶段接续)。

- **确认失败**：确认当前调用终止且失败时，把脱敏后的原因传给 `ctx.fail(reason)`，让异常向外传播。保存接续信息后抛普通异常会保留接续机会；子调用的 `fail` 只确认子调用。外部受理不明时保留身份，按[托管恢复规则](../hosting/recovery.md#保存和恢复)核对。

- **停止**：用 `ctx.signal` 响应停止。共享调用的最后一个等待者离开时才通知它停止。通知发出后仍要等调用结算，不能提前释放收尾所需的占用。可选的 `cancel(progress, ctx)` 处理已保存的外部工作；关闭服务时按接续处理。

- **回收未交付的资源**：准备随结果交出的临时资源（如借用引用）可监听 `ctx.discardSignal`。它只在所属最外层调用未能交付结果时通知。外层捕获子调用错误后正常返回时，仍由插件清理未交出的资源；已经提交的写入不会自动回滚。

## 插件如何报告故障

抛错或调用 `ctx.fail` 不会自动累计依赖故障。要让后续请求遵守[按依赖停发与恢复](../hosting/recovery.md#按依赖停发与恢复)的规则，插件需主动检查和报告：

1. 为每个依赖选稳定、非空、无首尾空白的非秘密名称。同一运行时按名称共享计数和停发状态。
2. 新外发前用 `await ctx.faults.wait(name, ctx.signal)` 等待放行。异步准备后，紧邻发送前再用 `ctx.faults.stopped(name)` 检查全部所需依赖；若已停发，回到等待步骤。
3. 按回包顺序同步调用 `ctx.faults.observe(name, reason)`，传入[固定原因](../../src/model.ts)（`unknown`、`site-offline`、`account-unpaid`、`credential-invalid` 或 `upload-offline`），或用 `null` 打断连续计数。随仓 Generate 已实现[提交分类与图床核验](../../examples/generate/references/protocol.md#给提交错误分类)。

在 `createRuntime` 或 `openProject` 返回的本地环境中，用 `jr.faults.inspect()` 查看故障，核实后用 `await jr.faults.restore(name)` 解除停发。托管服务由[管理员恢复](../hosting/recovery.md#管理员恢复)。
