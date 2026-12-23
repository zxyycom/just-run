# JR 性能测量

[文档导航](../document-navigation.md) · [复跑入口](guide.md#维护与复跑) · [性能分析与优化](../../.agents/skills/performance-optimization/SKILL.md)

从 JR 根目录运行。按[项目决策](../records/decisions/261219-analyze-cost-before-tuning.md)先对齐业务结果、次序和副作用，再比较同一场景的工作量。以下命令分别测不同路径。

## 入口与重复调用

- [`node benchmarks/entrypoints-cost.ts`](../../benchmarks/entrypoints-cost.ts) 对照有无共享额度的 `openProject` 调用。第一组包括打开项目及首调，第二组只计后续 100 次。读 `environments`、`declarations`、`reads`、`schedulers` 和 `connections`，分别定位环境创建、清单展开、文档读取、调度器创建和连接。调用次数只说明工作量，行为另用[定向加载](../testing/runtime.md#项目与常驻应用)核对。
- [`node tests/service/embed-runtime.integration.ts --cost`](../../tests/service/embed-runtime.integration.ts) 在[包外消费](../testing/runtime.md#打包和消费-node-库)基础上测导入、准备、首调和重复调用。注意 `firstMs` 用毫秒，`stableUs` 用微秒；区分稳态堆、RSS 和关闭后的堆。需 pnpm 11.9.0 和 Bun。

## 准入与保存成本

- **争用**：[`node benchmarks/quota-contention.ts`](../../benchmarks/quota-contention.ts) 对照 64 和 256 项的重试与排队。[日常测试](../../tests/scheduling/quota-usage.test.ts)只用 32 个排队项检查登记、顺序和候选检查量。先核对获配顺序、`grants` 与最终占用，再读 `attempts`、`checksIncludingInitial`。后者包含初次派发；[内核队列样本](../../vendor/scheduler-core/workflows/README.md#组合与等待)的 `checks` 从初次取票后起算，两者不能直接相减。
- **保存**：[`node benchmarks/persistence-cost.ts`](../../benchmarks/persistence-cost.ts) 对同一串保存输入比较 64 行与 512 行历史。先核对重开后的内容。稳态比较 `fullBytes` 与 `deltaBytes`，含初始和关闭快照的总量看 `fullTotal` 与 `deltaTotal`。编码和保存耗时取中位数，`reopenMs` 是单次重开。减少写入不等于省去宿主构造和比较完整快照的成本，实际外发与恢复另见[宿主验收](../testing/scheduling.md#验证保存和恢复)。

### 用小输入区分重复工作

- **是候选检查还是动作重试？** 用[同池对照](../../tests/scheduling/contention.ts)先占满一份 GPU，等所有动作都尝试后再归还。立即尝试组的 `attempts − grants` 是等待后重试次数，不计入内核的候选检查。排队组的 `attempts` 是登记次数。两组都要核对每人只获配一次和最终占用归零。
- **是登记还是派发？** 每组让 A 持 GPU 等 CPU，B 反向，另有 C 能自行归还第二份 GPU。每组使用独立的两个池。只把一张无关 disk 票改为常驻，登记结果应不变；改为让 C 常驻，B 才会加入互等。单独计入[登记判断](../../vendor/scheduler-core/src/queue.ts)访问的持有者与复制的池数，`admissionChecks` 看不到这段开销。
- **是竞争判断还是重试通知？** 让 n 份尚未接回的申请各要 n 个池各 1 份，每池余量 n。先让一个动作尝试每池增加 1 份，其余动作在同一修订各试一池。分别计候选检查、[生成依据](../../vendor/scheduler-core/docs/resources/state.md#等待立即调整的重试机会)时展开的净增池、JR 登记和最后退出时拆除的成员。再穿插无关池降额，分开计内核的超限检查、JR 匹配的通知键和实际唤醒次数。
- **是行重放还是调度重建？** 固定终态，重复恢复、暂停同一空闲池，改变连续增量条数。分别观察[重放每条记录](../../src/store-snapshot.ts)读取的旧行引用和[重建内核](../../vendor/scheduler-core/src/state.ts)的次数。重开后继续按原票归还，核对补位顺序与候选检查。

从 JR 根目录跑第一组，保留每档的两种申请方式：

```sh
node --input-type=module -e 'import { contention } from "./tests/scheduling/contention.ts";
for (const n of [1, 2, 4, 8, 16]) for (const queued of [false, true]) console.log(await contention(n, queued))'
```

### 何时重查调度策略

先看哪一步有机会推进，再决定是否增加索引或改变策略。下列例子都能用少量请求复现。

| 现象 | 区分原因的对照 | 什么结果值得改 |
| --- | --- | --- |
| 大额申请一直等 | 两张原票各占一份 GPU，队首要两份。轮流归还再立即取回，或先让两人都归还 | 前者从未凑齐两份；后者若仍被越过，检查[队序](../../vendor/scheduler-core/docs/resources/state.md#动态排队)。承诺等待上限前，先比较预留会闲置多少额度 |
| 一次归还引起多次重试 | 两人同时等一份 GPU，第一人收到通知后放弃，第二人仍要能取用 | 仅通知第一人可能再也没有下一次归还。目标固定时对照[排队](../plugins/usage.md#占用失败与接续)，区分动作重试和内核重新检查 |
| 停滞组漏列小票 | 五张票各持 2、2、1、1、1 份，都等第六张；第六张要前者归还 4 份。比较 2+2 与 2+1+1 | [同步判据](../../vendor/scheduler-core/docs/decisions/261223-reject-proven-wait-cycles.md)能发现停滞，但不保证找全替代组合。需要按票穷举归因时，单独评估按需诊断成本 |
| 长期运行后恢复变慢 | 分别增加未确认占用和连续增量。核对[确认释放](../../tests/hosting/instance-usage.test.ts)后仍存活的监听、差异比较取行、重放取行和索引重建 | 旧票还在不代表监听泄漏；只有行重放超出预算且是主因时才改区间读取 |

**复核历史样本**：在 JR 根用以下命令找对照报告和同目录脚本。复跑源码插桩时，按对应提交取 JR 和子模块，保留报告指定的本地基线历史。

- 七类场景（内核 `219cf0d`）：`git show f5565c3:changes/optimize-scheduling-edge-cases/resources/scenarios.md`。例如 16 人争一份额度，共重试 136 次；固定 85 行重放 16 条增量，取旧行 1,360 次，内核只在终态重建一次。
- 登记、许可、重试（内核 `49430b8`）：`git show 6a19703:changes/rewrite-scheduling-impacts/resources/delivery-cost.md`。同目录还有 `registration-cost.md` 和 `propagation.md`。分别看模拟票次、求值位置和监听成员，三者不能相加或换算成耗时。

### 批量控制和改边

**共享许可**：让 A 和 B 都需要按需工作 W，W 之后接一条按需工作链。反复暂停、恢复 A，对照 B 始终放行与始终暂停。分开统计[许可传播](../../vendor/scheduler-core/docs/resources/relations.md#保存恢复与成本)预先收集的位置、求值位置和实际读边。再反转链首的一条边，另计改图和恢复时维护层号的成本。

**内核现有样本**：在内核目录运行 [`node workflows/bulk.ts`](../../vendor/scheduler-core/workflows/README.md#组合与等待)。给 32 个目标各增加一个观察对象，每项原有 64 个。比较整列替换和差异编辑的输入引用数 `refs`、增量字节 `bytes`。两种写法都只提交一次；这些读数不衡量复制、验环或修复队序的耗时。

**另做宿主成本对照时**，参照[执行控制测试](../../tests/scheduling/host-executions.test.ts)准备两个相同的隔离环境，暂停资源池并等全部任务入队。一边用 `controlExecutions` 一次暂停 K 项，另一边用 `control` 逐项暂停 K 次。重开后核对只有目标项暂停、插件未运行，再比较回执条数、编码字节、通知和保存次数。逐项操作有 K 次独立受理，不能替代多选的整体校验和按操作号重放。

## 测量交接与绑定成本

在仓库根运行 [`node benchmarks/handoff-cost.ts`](../../benchmarks/handoff-cost.ts)。同一个[宽度判断函数](../../examples/video-size/tools/check.mjs)分别调用本地函数、原生命令和临时回环服务。每条路径各执行 3 次，核对提供方收到的字符串数组、等于下限、低于下限和无效宽度的结果。无需视频文件或 `ffprobe`。

运行 `node benchmarks/handoff-cost.ts --cost` 追加以下对照。保存运行环境和输出，按各组的预热、样本数、P50、P95 和范围比较；吞吐按计时段串行换算。

| 对照 | 如何读数 |
| --- | --- |
| 回执 | 查询同一已完成批次，另计终端 JSON 再编码和解析。固定第二项排队，统计 1 次或 4 次查询加一次完整终态的 JSON 字节。`projectedStatusThenFullBytes` 是只查状态再取全量的推算，现有接口仍返回完整回执 |
| [子进程](../../benchmarks/support/handoff-probe.mjs) | 逐行 JSON，分别跑空操作和宽度判断。每次启动与复用进程各调用 7 次；前者总耗时含启动，后者单列启动。写入、读回（含业务）、解码和验收分列，不含进程退出 |
| [编码与 Worker](../../benchmarks/support/handoff-measure.ts) | JSON 与 `node:v8` 只测本地字节往返。单读者比较复制与转移，双读者比较两份复制与一次复制到共享缓冲。`copyBytes` 按消息语义算，`readBytes` 仍计每个读者的遍历。它们不是 JR 新增的传输协议 |

**增量读取**另看 [`node --test tests/execution/handoff.test.ts`](../../tests/execution/handoff.test.ts) 的完整快照读取次数和收到的变化字段数。它依赖已知的顶层替换；内存提供方写入仍准备完整快照，消费者还须核对修订，内容校验也可能遍历整表。

### 绑定表与派发

分开核对[目录](../../src/catalog.ts)、[派发](../../src/host.ts)与[调用](../../src/runtime.ts)。同一修订有 `A` 个可见绑定、`B` 批普通提交时，快照的绑定表和批次引用共 `O(A + B)` 项。切版或授权范围不同要另计各份修订；完整快照仍保存批次、调用和结果。

普通托管派发时，无槽根动作只需自身；声明槽位或回调的根动作保留原可见范围，供替换实参解析新目标。固定表可共享，每项按实际取用的不同绑定数 `K` 隔离插件接收者，复制 `O(K)` 项。另计槽位遍历和实参校验。

项目动态补绑只写本次调用的副本。显式重跑含槽且带查重键的根动作时，还要复制原表以绕过根键。用 [`node --test tests/hosting/host.test.ts`](../../tests/hosting/host.test.ts) 核对共享、切版和原单接续。
