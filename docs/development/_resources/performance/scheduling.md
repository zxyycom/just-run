# 调度成本的扩展对照与历史样本

先跑[当前的争用和保存测量](../../performance.md#准入与保存成本)。如果获配次数、候选检查或写入量解释不了差异，再选下面的对照。手工设计的场景用于区分原因，实测范围以对应报告为准。

## 用小输入区分重复工作

在 JR 根目录运行[同池对照](../../../../plugins/execution/benchmarks/contention.ts)。先占满唯一一份 GPU，等所有动作都尝试后再归还。

```sh
node --input-type=module -e 'import { contention } from "./plugins/execution/benchmarks/contention.ts";
for (const n of [1, 2, 4, 8, 16]) for (const queued of [false, true]) console.log(await contention(n, queued))'
```

两组都应每人获配一次，最终占用归零。立即尝试组用 `attempts − grants` 计等待后的重试次数；排队组用 `attempts` 计登记次数，只有这组要求按登记顺序获配。两组的候选检查都看 `checksIncludingInitial`。

以下场景还要插桩。先按[历史版本和报告](#复核历史样本)确认计数位置：

- **互等登记**：每组用独立的 CPU、GPU 池。A 持 GPU 等 CPU，B 反向，C 能自行归还第二份 GPU。把无关的磁盘票改为常驻，B 仍能登记；改为让 C 常驻，B 才因互等被拒。
  单独计[登记判断](../../../../vendor/scheduler-core/src/queue.ts)访问的持有者数和复制的池数，`admissionChecks` 不含这段工作。
- **重试通知**：取 n 个池，每池余量 n。n 份待接回的申请都要每池 1 份。首个动作尝试每池增 1，其余 n − 1 人在同一修订各试一池。
  分开计候选检查、[生成依据](../../../../vendor/scheduler-core/docs/resources/state.md#等待立即调整的重试机会)时读取的净增池项、JR 登记和最后一人退出时拆除的成员。
  另对照无关池降额，区分内核超限检查、JR 匹配的键和实际唤醒次数。
- **增量恢复**：交替暂停和恢复同一空闲池，固定终态，只改变增量条数。分别计[每条增量](../../../../plugins/service/state/snapshot.ts)读取的旧行引用和[重建内核](../../../../vendor/scheduler-core/src/state.ts)的次数。重开后按原票归还，核对补位顺序与候选检查。

任务已清理或等待者已退出时，对照[生命周期调查](../../../records/investigations/261223-check-scheduling-lifetimes.md)检查重开前的落盘状态、清理访问的回执和在途工作仍持有的回调。仅看重开后的任务数，会漏掉恢复时才清除的旧池和任务表以外的引用。

## 何时重查调度策略

先看哪一步有机会推进，再决定是否增加索引或改变策略。下列例子都能用少量请求复现。

| 现象 | 区分原因的对照 | 什么结果值得改 |
| --- | --- | --- |
| 大额申请一直等 | 两张原票各占一份，GPU 已满。队首只缺两份 GPU。轮流归还再立即取回，或先让两人都归还 | 前者从未凑齐两份；后者若仍被越过，检查[队序](../../../../vendor/scheduler-core/docs/resources/state.md#动态排队)。承诺等待上限前，先比较预留会闲置多少额度 |
| 一次归还引起多次重试 | 两人同时等一份 GPU，第一人收到通知后放弃，第二人仍要能取用 | 仅通知第一人可能再也没有下一次归还。目标固定时对照[排队](../../../../plugins/execution/docs/context.md#占用失败与接续)，区分动作重试和内核重新检查 |
| 停滞组漏列小票 | 五张票分持 2、2、1、1、1 份 GPU，都等第六张的 CPU；第六张要 4 份 GPU。全部登记后把 GPU 容量从 14 降到 7 | [同步判据](../../../../vendor/scheduler-core/docs/decisions/261223-reject-proven-wait-cycles.md)在该轮调查中能找到 2+2，却漏掉 2+1+1。需要穷举替代组合时，单独评估按需诊断成本 |
| 长期运行后恢复变慢 | 分别增加未确认占用和连续增量。核对[确认释放](../../../../tests/hosting/instance-usage.test.ts)后仍存活的监听、差异比较取行、重放取行和索引重建 | 旧票还在不代表监听泄漏；只有行重放超出预算且是主因时才改区间读取 |

## 批量控制和改边

**共享许可**：A、B 共用以 W 开头的按需工作链。反复暂停、恢复 A，对照 B 始终放行与始终暂停。分别计[许可传播](../../../../vendor/scheduler-core/docs/resources/relations.md#保存恢复与成本)求值的位置数和实际读取的边数。另加 B → X，在 X → W 和 W → X 间反复换向，单独计改图和恢复时维护层号的成本。

**内核样本**：在内核目录运行 [`node workflows/bulk.ts`](../../../../vendor/scheduler-core/workflows/README.md#组合与等待)。给 32 个目标各增加一个观察对象，每项原有 64 个。
比较整列替换和差异编辑的输入引用数 `refs`、增量字节 `bytes`。两种写法都只提交一次；这些读数不衡量复制、验环或修复队序的耗时。

**另做宿主成本对照时**，参照[执行控制测试](../../../../tests/scheduling/host-executions.test.ts)按[隔离要求](../../../testing/strategy.md#隔离与证据)准备两个相同的临时环境，暂停资源池并等全部任务入队。

一边用 `controlExecutions` 一次暂停 K 项，另一边用 `control` 逐项暂停 K 次。重开后核对只有目标项暂停、插件未运行，再比较回执条数、编码字节、通知和保存次数。

逐项操作有 K 次独立受理，不能替代多选的整体校验和按操作号重放。

## 复核历史样本

[小规模调度调查及探针](../../../records/investigations/261223-trace-local-scheduling-costs.md#调查范围与复核)对应优化前的实现。以下命令在 JR 根目录读取历史报告，依次查边界场景、互等与许可传播、重试和局部优化。复跑时保留两仓 Git 历史，在独立副本中使用各报告指定的 JR 和内核版本；插桩位置只适用于相应源码。

```sh
git show f5565c3:changes/optimize-scheduling-edge-cases/resources/scenarios.md
git show f5565c3:changes/optimize-scheduling-edge-cases/resources/findings.md
git show 6a19703:changes/rewrite-scheduling-impacts/resources/registration-cost.md
git show 6a19703:changes/rewrite-scheduling-impacts/resources/propagation.md
git show 6a19703:changes/rewrite-scheduling-impacts/resources/delivery-cost.md
git show 3057d70:docs/records/investigations/261223-trace-local-scheduling-costs.md
git show ba64bf7:changes/reduce-scheduling-rework/resources/measurements.md
```

### 局部优化前后

Linux x86-64、Node 24.18.0 和 26.8.2 上，以 JR `3057d70`、内核 `7c726ae` 为基线，对照 JR `ba64bf7`、内核 `85257ff`。下表摘录规模为 16 时的操作计数，不能换算成端到端耗时。

| 输入 | 优化前 → 后 | 仍需计入 |
| --- | --- | --- |
| 16 个根项同键共享 | 已完成回执编码 136 → 16 次 | 在线确认和调用行编码各 16 次，完整正文与增量字节另计 |
| 16 份跨 16 池的申请，16 人分属不同修订 | JR 索引成员 4,656 → 576 | 资格判断仍读 4,096 个池项 |
| 恢复后稳定支持者排末位 | 读取直接需求方 248 → 23 次 | 失去全部支持时仍可能读遍直接需求方 |
| 持有量不等，同池短缺门槛相同且申请者不自持该池 | 首次登记二分检查 4,369 → 272 次 | 只在同次求解中复用最近一次同门槛证据，仍须排序持有者并连边。无关池归还省下的是短缺项排序 |
