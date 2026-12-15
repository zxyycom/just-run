# 绑定插件

请求用 `$实例名` 选择动作。[本地配置](../examples/local.yaml)在 `plugins` 中绑定实例；[托管服务](hosting.md#准备与连接)从 `init.plugins` 初始化绑定，由服务加载和执行模块。

用 `count: ./plugins/count.mjs` 把实例名绑定到[普通函数](../examples/plugins/count.mjs)。需要附加约束时，改用带 `module` 的对象；模块和 Schema 路径相对配置文件。`default(input, ctx)` 返回 JSON 值或解析到该值的 Promise。普通函数可以只接收 `input`。

| 配置 | 作用 |
| --- | --- |
| `version` | 默认 `local`；托管服务用 `manage register` 切换绑定时须显式指定版本。实现、依赖或影响结果的配置变化时换版本 |
| `slots` | 声明嵌套调用的位置，如 `/media/*/from`，`*` 匹配数组项。槽外的 `$实例名` 按数据传递 |
| `readOnly` | 标明只读实例，允许 `ctx.get` 取值。只读实例和求键阶段也只能调用只读动作 |
| `schema`、`resultSchema` | 分别校验声明输入与产出。替换输入时再校验一次。可用内联 Schema 或 `.json` 路径 |
| `uses` | 声明执行开始时的占用；嵌套调用同样生效 |

## 嵌套调用与复用

[示例插件](../examples/plugins/video.mjs)用 `await ctx.get(item.from)` 取直接值或读取只读动作，用 `await ctx.call(item.via, source)` 显式执行上传。传入原槽位中的表达式，第二个参数可整体替换该动作的输入。未访问的槽位只预检。

同一批次、项名和嵌套路径标识一个调用位置。按原输入和绑定回到同一位置时沿用原调用。不同位置默认分别执行；可选的 `key(input, ctx)` 返回 JSON 查重键，同一运行时按实例名、版本和键共享在执行的调用或成功结果。不同授权范围应隔离运行时。

## 占用、失败与接续

- **调整占用**：受调度的插件用 `ctx.setUsage({cpu: 1})` 提交完整新用量，省略的额度即归还。返回 `ok: false` 时保留原占用，查 `reasons` 或 `paused`，需要等待时 `await ctx.wait()` 后重新申请。分阶段释放额度见 [Generate 示例](../examples/generate/README.md#按阶段接续)。
- **等待子调用**：若子调用也需要父调用持有的唯一名额，父调用先用 `ctx.setUsage({})` 让出，再调用子项。其他任务也可能先取得名额。父调用继续使用该资源前须重新申请。
- **报告与保存**：`ctx.report(value)` 替换最近一次公开进度。用 `await ctx.save(progress)` 单独保存非 `null` 的私有接续信息，供 `resume(progress, ctx)` 按原身份续办，原输入在 `ctx.input`。涉及外发时，发送前保存尝试身份和意图。若上游返回任务号，再保存该号码，供接续时查原单。
- **确认失败**：确认当前调用终止且失败时，把脱敏后的原因传给 `ctx.fail(reason)`，让异常向外传播。保存接续信息后抛普通异常会保留接续机会；子调用的 `fail` 只确认子调用。外部受理不明时保留身份，按[托管恢复规则](hosting.md#保存和恢复)核对。
- **停止**：用 `ctx.signal` 响应停止。共享调用的最后一个等待者离开时才通知它停止。通知发出后仍要等调用结算，不能提前释放收尾所需的占用。可选的 `cancel(progress, ctx)` 处理已保存的外部工作；关闭服务时按接续处理。

## 插件如何报告故障

抛错或调用 `ctx.fail` 不会自动累计依赖故障。要让后续请求遵守[按依赖停发与恢复](hosting.md#按依赖停发与恢复)的规则，插件需主动检查和报告：

1. 为每个依赖选稳定、非空、无首尾空白的非秘密名称。同一运行时按名称共享计数和停发状态。
2. 新外发前用 `await ctx.faults.wait(name, ctx.signal)` 等待放行。异步准备后，紧邻发送前再用 `ctx.faults.stopped(name)` 检查全部所需依赖；若已停发，回到等待步骤。
3. 按回包顺序同步调用 `ctx.faults.observe(name, reason)`，传入[固定原因](../src/model.ts)或用 `null` 打断连续计数。随仓 Generate 已实现[提交分类与图床核验](../examples/generate/references/protocol.md#给提交错误分类)。

在嵌入式运行时中，用 `runtime.faults.inspect()` 查看故障，核实后用 `await runtime.faults.restore(name)` 解除停发。托管服务由[管理员恢复](hosting.md#管理员恢复)。

## 嵌入运行时

程序内跨批共享额度可按[调度工作流](../workflows/scheduled.ts)复用调度器；要同时共享查重和依赖停发状态，复用同一个 [`runtime`](../src/runtime.ts)。用 [`expandRequest`](../src/request.ts) 取出 `tasks` 和 `schedule`，调用 `runtime.run(tasks, batchId, signal, schedule)`。

[调度适配](../src/scheduler.ts)把批内和共享上限映射为不同的具名额度，由 [scheduler-core 子模块](../vendor/scheduler-core)选择可运行的调用并分配额度。Just Run 解释等待原因、驱动插件并保存调用身份。按实际占用判断剩余额度：等待子调用的父调用仍算运行中，但可能已让出名额。

本地 `run` 不自动落盘。`runtime.snapshot()` 只含调用记录，跨重启保存调度与故障状态见[托管快照](hosting.md#保存和恢复)。
