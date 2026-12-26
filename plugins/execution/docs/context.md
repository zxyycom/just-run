# 管理动作额度与外部工作

[绑定为动作](../../actions/docs/binding.md#模块与声明)的函数可用第二个参数 `ctx` 读取当前动作名 `ctx.action` 和输入 `ctx.input`。向外部系统发起工作时，先确定怎样[保存进度和响应停止](#子调用和外部工作)，再按依赖[报告故障](#插件如何报告故障)。

## 调用其他动作

把输入里[声明为槽位](../../actions/docs/binding.md#嵌套调用与复用)的原字段传给 `ctx`，不要复制或重新拼装调用表达式。按实参来自哪里选择：

- 直接值或只读调用：`await ctx.get(input.text)` 返回原值，或按需调用只读动作并取结果。
- 普通槽位里的调用：`await ctx.call(input.text)` 使用表达式中的输入。传第二个参数可整体替换输入；原输入仍须通过预检，替换值也会校验。
- [回调](../../actions/docs/binding.md#回调参数)：`await ctx.call(input.upload, input.image)` 必须提供第二个参数。实参先按回调的 `schema` 检查，再按目标动作的声明检查。返回时先检查目标的 `resultSchema`，再检查回调的返回约定。

只读动作和求键阶段只能调用只读动作。子调用继承当前调用的取消信号和额度约束，计入[动作嵌套深度](../../actions/docs/binding.md#动作嵌套深度)。即使[复用已有结果](../../actions/docs/binding.md#调用位置与查重键)，也要满足本次槽位或回调的约定。

## 占用、失败与接续

先用[环境的 `limits` 和动作的 `uses`](scheduling.md#限制本批用量)安排初始占用。额度接口只在受调度的动作执行期间可用，求键阶段不可用。调整时按逻辑池名提交**完整目标用量**，不手动展开[组合资源](scheduling.md#组合资源)。

例如已持有 1 份 CPU，要再用 1 份 GPU，目标写 `{cpu: 1, gpu: 1}`；只写 `{gpu: 1}` 表示同时归还 CPU，`{}` 归还全部。

换算后只检查净增加的池：目标总量不能超过容量，增加量不能超过可用余量。整次获配才替换，被拒保留原占用。只需减少或归还用 `ctx.setUsage`，降额或暂停也可以归还。

| 需要什么 | 调用与结果 |
| --- | --- |
| 有余量就用，否则改方案 | `ctx.setUsage(target)` 同步尝试，不入队。先满足本轮能获配的排队项，再用余量。检查返回值的 `ok`；失败时 `exceeded` 表示超限，`paused` 表示暂停，`reasons` 按 `scope` 区分共享池 `shared` 和批内池 `batch` |
| 自己决定何时重试 | 暂时未获配时，用 `await ctx.wait()` 等变化通知，再重试 `ctx.setUsage(target)`。目标超限时应改方案或等扩容，单靠归还无法满足申请 |
| 获配后再继续 | `await ctx.requestUsage(target, {id, timeoutMs: 30000})` 与初次派发一起排队。成功返回时已经记账，不要再调一次 `setUsage` |
| 只撤销本票的等待 | `ctx.cancelUsage(id)`，或在申请选项中传独立的 `signal`，事件发生时中止该信号。撤销等待不停止动作，也不归还原占用 |

`ctx.wait()` 只通知重试，不预留额度。例如，原本能获配但还没接回的申请暂停或撤销后，即使实际用量没变，其他动作也可能收到通知。

## 排队与撤销

- **申请编号**：`id` 是同一调度器内唯一、无首尾空白的非空字符串。每次新申请用新号，例如 `const id = crypto.randomUUID()`，不要用固定的项名。每个调用的调度票最多挂一份申请，未决时先撤销或等它结束，再改用量。

- **排队位置**：调额申请和初次派发遵循[同一套分配规则](scheduling.md#预览通过后为什么还要等)。托管时，管理员[改序](../../service/docs/operations/queue.md#调整申请顺序)只移动本次申请，原票、申请号、占用和截止时间不变。

- **时限**：省略 `timeoutMs` 不设截止时间；填 `0` 到 `2147483647` 的整数毫秒，0 表示立即到期，不是立即尝试。暂停期间继续计时。

  超时与信号、手动撤销一样返回撤销错误；正在等待的动作可用 `error.cause?.name === "TimeoutError"` 识别计时器超时，重启后不要依赖该原因。

- **判断结果**：排队被拒或撤销时看异常的 `code`：`exceeded` 超限，`deadlock` 新申请导致资源互等，`cancelled` 撤销。参数或编号错误另行抛错。

  撤销与获配以先提交者为准；`cancelUsage` 返回 `cancelled`、`granted`、`exceeded` 或 `missing`（本票无此记录）。返回 `granted` 时已获配，按实际使用情况归还。

- **托管接续**：申请前用 `await ctx.save(progress)` 保存编号、目标和业务进度。`resume` 用原编号和目标接回同一申请，沿用已记录的绝对截止时间，不重扣已获配的份额。接续时按需重新绑定事件信号。管理员可[查申请和撤销等待](../../service/docs/operations/limits.md#查额度和等待)。

## 子调用和外部工作

- **等待子调用**：若子调用也需要父调用持有的唯一名额，父调用先用 `ctx.setUsage({})` 让出，再调用子项。其他任务也可能先取得名额。父调用继续使用该资源前须重新申请。

- **报告与保存**：`ctx.report(value)` 替换最近一次公开进度。用 `await ctx.save(progress)` 单独保存非 `null` 的私有接续信息，
  供 `resume(progress, ctx)` 按原身份续办，原输入在 `ctx.input`。

  涉及外发时，发送前保存尝试身份和意图。若上游返回任务号，再保存该号码，供接续时查原单。只有外发意图时，不能据此判定上游是否受理。

- **确认失败**：确认当前调用终止且失败时，把脱敏后的原因传给 `ctx.fail(reason)`，让异常向外传播。子调用的 `fail` 只确认子调用。

  保存接续信息后抛普通异常会保留接续机会。外部受理不明时保留身份，按[托管恢复规则](../../service/docs/operations/recovery.md#保存和恢复)核对。

- **停止**：用 `ctx.signal` 响应停止。共享调用的最后一个等待者离开时才通知它停止。通知发出后仍要等调用结算，不能提前释放收尾所需的占用。可选的 `cancel(progress, ctx)` 处理已保存的外部工作；关闭服务时按接续处理。

- **回收未交付的资源**：准备随结果交出的临时资源（如借用引用）可监听 `ctx.discardSignal`。它只在所属最外层调用未能交付结果时通知。外层捕获子调用错误后正常返回时，仍由插件清理未交出的资源；已经提交的写入不会自动回滚。

## 插件如何报告故障

抛错或调用 `ctx.fail` 不会自动累计依赖故障。要让后续请求遵守[按依赖停发与恢复](../../service/docs/operations/recovery.md#按依赖停发与恢复)的规则，插件需主动检查和报告：

1. 为每个依赖选稳定、非空、无首尾空白的非秘密名称。同一运行时按名称共享计数和停发状态。
2. 新外发前用 `await ctx.faults.wait(name, ctx.signal)` 等待放行。异步准备后，紧邻发送前再用 `ctx.faults.stopped(name)` 检查全部所需依赖；若已停发，回到等待步骤。
3. 按回包顺序同步调用 `ctx.faults.observe(name, reason)`。用 `null` 打断连续计数，报告故障时只传以下原因之一：

   `unknown`、`site-offline`、`account-unpaid`、`credential-invalid` 或 `upload-offline`。

   若请求可能跨越停发和恢复，插件须区分外发轮次。旧轮次回包只用于结算原单，不再调用 `observe`。

在 `createRuntime` 或 `openActions` 返回的本地环境中，用 `jr.faults.inspect()` 查看故障，核实后用 `await jr.faults.restore(name)` 解除停发。托管服务由[管理员恢复](../../service/docs/operations/recovery.md#管理员恢复)。
