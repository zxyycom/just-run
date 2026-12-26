# JR 性能测量

[文档导航](../document-navigation.md) · [复跑入口](../testing/strategy.md#维护与复跑) · [核对工作量与性能](#核对工作量与性能)

下表五组测量只支持从 JR 源码调用。按[源码准备](setup.md#从本仓运行)检出配套的调度内核、恢复开发依赖，保留仓库相对布局。
启动测量通过 JR 回调执行源码自检；其余测量从各领域的 pnpm 工作区加载[子进程探针](../../plugins/extensions/development-probes/README.md#在独立子进程中运行测量)。

| 想测什么 | 在仓库根目录运行 | 子进程读取的源码入口 | 从哪里读结果 |
| --- | --- | --- | --- |
| [启动自检](../../requests/measure-startup.yaml) | `bun run just-run measure-startup` | [launcher/main.ts](../../plugins/launcher/main.ts) | 毫秒摘要 |
| [运行库入口与交接](../../requests/measure-runtime.yaml) | `bun run just-run measure-runtime` | [entrypoints-cost.ts](../../plugins/runtime/benchmarks/entrypoints-cost.ts)、[handoff-cost.ts](../../plugins/runtime/benchmarks/handoff-cost.ts) | 按任务 `id` 找 `entrypoints` 和 `handoff`，读 `result.stdout` |
| [额度争用](../../requests/measure-execution.yaml) | `bun run just-run measure-execution` | [quota-contention.ts](../../plugins/execution/benchmarks/quota-contention.ts) | `stdout` |
| [保存与系统采样](../../requests/measure-service.yaml) | `bun run just-run measure-service` | [persistence-cost.ts](../../plugins/service/benchmarks/persistence-cost.ts)、[system-monitor.ts](../../plugins/service/benchmarks/system-monitor.ts) | 按任务 `id` 找 `persistence` 和 `monitor`，读 `result.stdout` |
| [媒体进程复用](../testing/native-process-cost.md) | `bun run just-run measure-native-process` | [native-media.ts](../../plugins/native-process/benchmarks/native-media.ts) | `stdout`；需另备媒体工具 |

[根清单](../../jr.yaml)用 `dev: true` 默认排除测量项目。测量动作按相对路径启动上表的文件，场景还要加载同仓的被测实现。
因此直接构建测量项目或把动作编入固定组合时，项目会在[准备资源](../../plugins/build/docs/resources.md)时拒绝交付，并提示对应的源码命令。

按[项目决策](../records/decisions/261219-analyze-cost-before-tuning.md)先对齐结果、次序和副作用，再比较工作量。
各场景用独立临时工作区启动子进程，非零退出会使请求失败。交接测量的服务诊断另见与 `stdout` 同级的 `stderr`。

只测系统采样时，把 `run: {$serviceBench.monitor: {}}` 通过标准输入交给 `bun run just-run run -`，读首项的 `result.stdout`。

采样用 System Monitor 源码、临时宿主和父子进程通信。两组都应在同一批内重连并读到更新的样本，只有 `watch` 组产生进度报告。

## 核对工作量与性能

用[性能分析与优化](../../.agents/skills/performance-optimization/SKILL.md)推导成本、选择对照并判断是否值得改动。JR 的命令与读数按路径查：[入口与重复调用](#入口与重复调用)、[准入与保存成本](#准入与保存成本)、[交接与绑定成本](#测量交接与绑定成本)。

## 入口与重复调用

- **启动**：在三个独立临时目录中各启动一次源码入口，核对 `global-jr check` 成功。
  [开发探针](../../plugins/extensions/development-probes/README.md)计入回调、工作区准备、进程启动和清理。
- **运行库入口**：`runtimeBench.entrypoints` 对照有无共享额度的 `openActions` 调用。第一组包括打开动作清单及首调，第二组只计后续 100 次。
  - 读 `environments`、`declarations`、`reads`、`schedulers` 和 `connections`，分别定位环境创建、清单展开、文档读取、调度器创建和连接。
  - 调用次数只说明工作量，行为另用[定向加载](../testing/runtime.md#项目与常驻应用)核对。
- **包外对照**：[`node tests/service/embed-runtime.integration.ts --cost`](../../tests/service/embed-runtime.integration.ts) 在[包外消费](../testing/runtime.md#打包和消费-node-库)基础上测导入、准备、首调和重复调用。需 pnpm 11.9.0 和 Bun。
  注意 `firstMs` 用毫秒，`stableUs` 用微秒；区分稳态堆、RSS 和关闭后的堆。

## 准入与保存成本

- **争用**：`executionBench.contention` 对照 64 和 256 项的重试与排队。[日常测试](../../tests/scheduling/quota-usage.test.ts)只用 32 个排队项检查登记、顺序和候选检查量。
  - 先核对获配顺序、`grants` 与最终占用，再读 `attempts`、`checksIncludingInitial`。
  - `checksIncludingInitial` 包含初次派发；[内核队列样本](../../vendor/scheduler-core/workflows/README.md#组合与等待)的 `checks` 从初次取票后起算，两者不能直接相减。
- **保存**：`serviceBench.persistence` 对同一串保存输入比较 64 行与 512 行历史。先核对重开后的内容。
  - 对比 16 次更新的 `fullBytes` 与 `deltaBytes`，含初始和关闭快照的总量看 `fullTotal` 与 `deltaTotal`。编码和保存耗时跳过前 3 次更新后取中位数，`reopenMs` 是单次重开。
  - 减少写入不等于省去宿主构造和比较完整快照的成本，实际外发与恢复另见[宿主验收](../testing/scheduling.md#验证保存和恢复)。

### 用小输入区分重复工作

当获配次数、候选检查数或日志大小没有解释开销时，分开数父关系读取、互等取证、重试登记、接回名单和重复编码。[小规模调度调查](../records/investigations/261223-trace-local-scheduling-costs.md)记录的是优化前的实现，新旧探针分别在[对应提交](#复核历史样本)运行。

若任务已经清理或等待者已经退出，按[生命周期对照](../records/investigations/261223-check-scheduling-lifetimes.md)分别检查重开前的落盘状态、清理实际访问的回执和在途工作仍持有的回调。只看重开后的任务数，会漏掉恢复时才清除的旧池和没有出现在任务表中的引用。

[同池对照](../../plugins/execution/benchmarks/contention.ts)先占满唯一一份 GPU，等所有动作都尝试后再归还。两组都应每人获配一次，最终占用归零。
立即尝试组用 `attempts − grants` 计等待后的重试次数；排队组用 `attempts` 计登记次数。内核的候选检查另看 `checksIncludingInitial`。

```sh
node --input-type=module -e 'import { contention } from "./plugins/execution/benchmarks/contention.ts";
for (const n of [1, 2, 4, 8, 16]) for (const queued of [false, true]) console.log(await contention(n, queued))'
```

以下对照需要另行计数，插桩位置见[历史样本](#复核历史样本)：

- **互等登记**：每组用独立的 CPU、GPU 池。A 持 GPU 等 CPU，B 反向，C 能自行归还第二份 GPU。把无关的磁盘票改为常驻，B 仍能登记；改为让 C 常驻，B 才因互等被拒。
  单独计[登记判断](../../vendor/scheduler-core/src/queue.ts)访问的持有者数和复制的池数，`admissionChecks` 不含这段工作。
- **重试通知**：取 n 个池，每池余量 n。n 份待接回的申请都要每池 1 份。首个动作尝试每池增 1，其余 n − 1 人在同一修订各试一池。
  分开计候选检查、[生成依据](../../vendor/scheduler-core/docs/resources/state.md#等待立即调整的重试机会)时读取的净增池项、JR 登记和最后一人退出时拆除的成员。
  另对照无关池降额，区分内核超限检查、JR 匹配的键和实际唤醒次数。
- **增量恢复**：交替暂停和恢复同一空闲池，固定终态，只改变增量条数。分别计[每条增量](../../plugins/service/state/snapshot.ts)读取的旧行引用和[重建内核](../../vendor/scheduler-core/src/state.ts)的次数。重开后按原票归还，核对补位顺序与候选检查。

### 何时重查调度策略

先看哪一步有机会推进，再决定是否增加索引或改变策略。下列例子都能用少量请求复现。

| 现象 | 区分原因的对照 | 什么结果值得改 |
| --- | --- | --- |
| 大额申请一直等 | 两张原票各占一份，GPU 已满。队首只缺两份 GPU。轮流归还再立即取回，或先让两人都归还 | 前者从未凑齐两份；后者若仍被越过，检查[队序](../../vendor/scheduler-core/docs/resources/state.md#动态排队)。承诺等待上限前，先比较预留会闲置多少额度 |
| 一次归还引起多次重试 | 两人同时等一份 GPU，第一人收到通知后放弃，第二人仍要能取用 | 仅通知第一人可能再也没有下一次归还。目标固定时对照[排队](../../plugins/execution/docs/context.md#占用失败与接续)，区分动作重试和内核重新检查 |
| 停滞组漏列小票 | 五张票分持 2、2、1、1、1 份 GPU，都等第六张的 CPU；第六张要 4 份 GPU。全部登记后把 GPU 容量从 14 降到 7 | [同步判据](../../vendor/scheduler-core/docs/decisions/261223-reject-proven-wait-cycles.md)在此例能找到 2+2，却漏掉 2+1+1。需要穷举替代组合时，单独评估按需诊断成本 |
| 长期运行后恢复变慢 | 分别增加未确认占用和连续增量。核对[确认释放](../../tests/hosting/instance-usage.test.ts)后仍存活的监听、差异比较取行、重放取行和索引重建 | 旧票还在不代表监听泄漏；只有行重放超出预算且是主因时才改区间读取 |

### 批量控制和改边

**共享许可**：A、B 共用以 W 开头的按需工作链。反复暂停、恢复 A，对照 B 始终放行与始终暂停。分别计[许可传播](../../vendor/scheduler-core/docs/resources/relations.md#保存恢复与成本)求值的位置数和实际读取的边数。另加 B → X，在 X → W 和 W → X 间反复换向，单独计改图和恢复时维护层号的成本。

**内核现有样本**：在内核目录运行 [`node workflows/bulk.ts`](../../vendor/scheduler-core/workflows/README.md#组合与等待)。给 32 个目标各增加一个观察对象，每项原有 64 个。
比较整列替换和差异编辑的输入引用数 `refs`、增量字节 `bytes`。两种写法都只提交一次；这些读数不衡量复制、验环或修复队序的耗时。

**另做宿主成本对照时**，参照[执行控制测试](../../tests/scheduling/host-executions.test.ts)准备两个相同的隔离环境，暂停资源池并等全部任务入队。

一边用 `controlExecutions` 一次暂停 K 项，另一边用 `control` 逐项暂停 K 次。重开后核对只有目标项暂停、插件未运行，再比较回执条数、编码字节、通知和保存次数。

逐项操作有 K 次独立受理，不能替代多选的整体校验和按操作号重放。

### 复核历史样本

在 JR 根目录查看报告。复跑时使用报告指定的 JR 与内核版本，保留两仓 Git 历史。源码插桩只适用于各自版本。

```sh
git show f5565c3:changes/optimize-scheduling-edge-cases/resources/scenarios.md
git show f5565c3:changes/optimize-scheduling-edge-cases/resources/findings.md
git show 6a19703:changes/rewrite-scheduling-impacts/resources/registration-cost.md
git show 6a19703:changes/rewrite-scheduling-impacts/resources/propagation.md
git show 6a19703:changes/rewrite-scheduling-impacts/resources/delivery-cost.md
git show 3057d70:docs/records/investigations/261223-trace-local-scheduling-costs.md
git show ba64bf7:changes/reduce-scheduling-rework/resources/measurements.md
```

`ba64bf7` 与内核 `85257ff` 的 16 档对照说明了哪些成本要分开数：

- 同键共享时，回执编码从 136 次降到 16 次，仍在线确认 16 次。另计调用行编码、完整正文和增量字节。
- 16 份跨 16 池的申请不变，16 人分属不同修订时，JR 索引成员从 4,656 降到 576，资格判断仍读 4,096 个池项。
- 恢复后稳定支持者排末位时，上游读取从 248 次降到 23 次；失去全部支持时仍可能读遍直接需求方。
- 不等额持有时，仅在同次求解、同一池内复用最近一个无自持申请的同门槛证据。单次二分检查从 4,369 降到 272，仍要排序持有者并连边。无关池归还省下的是短缺项排序。

这些计数不能换算成端到端耗时。

## 测量交接与绑定成本

`measure-runtime` 中的 `runtimeBench.handoff` 用同一个[宽度判断函数](../../examples/video-size/tools/check.mjs)分别调用本地函数、原生命令和临时回环服务。
每条路径各执行 3 次，核对提供方收到的字符串数组，以及等于下限、低于下限和无效宽度时的结果。无需视频文件或 `ffprobe`。

要追加以下对照，把 `run: {$runtimeBench.handoff: {cost: true}}` 通过标准输入交给 `bun run just-run run -`。
保存运行环境和输出，按各组的预热、样本数、P50、P95 和范围比较；吞吐按计时段串行换算。

| 对照 | 如何读数 |
| --- | --- |
| 回执 | 查询同一已完成批次，另计终端 JSON 再编码和解析。固定第二项排队，统计 1 次或 4 次查询加一次完整终态的 JSON 字节。`projectedStatusThenFullBytes` 是只查状态再取全量的推算，现有接口仍返回完整回执 |
| [子进程](../../plugins/runtime/benchmarks/support/handoff-probe.mjs) | 逐行 JSON，分别跑空操作和宽度判断。每次启动与复用进程各调用 7 次；前者总耗时含启动，后者单列启动。写入、读回（含业务）、解码和验收分列，不含进程退出 |
| [编码与 Worker](../../plugins/runtime/benchmarks/support/handoff-measure.ts) | JSON 与 `node:v8` 只测本地字节往返。单读者比较复制与转移，双读者比较两份复制与一次复制到共享缓冲。`copyBytes` 按消息语义算，`readBytes` 仍计每个读者的遍历。它们不是 JR 新增的传输协议 |

**增量读取**另看 [`node --test tests/execution/handoff.test.ts`](../../tests/execution/handoff.test.ts) 的完整快照读取次数和收到的变化字段数。它依赖已知的顶层替换；内存提供方写入仍准备完整快照，消费者还须核对修订，内容校验也可能遍历整表。

### 绑定表与派发

分开核对[目录](../../plugins/service/state/catalog.ts)、[派发](../../plugins/service/host/host.ts)与[调用](../../plugins/execution/runtime.ts)。同一修订有 `A` 个可见绑定、`B` 批普通提交时，快照的绑定表和批次引用共 `O(A + B)` 项。切版或授权范围不同要另计各份修订；完整快照仍保存批次、调用和结果。

普通托管派发时，无槽根动作只需自身；声明槽位或回调的根动作保留原可见范围，供替换实参解析新目标。固定表可共享，每项按实际取用的不同绑定数 `K` 隔离插件接收者，复制 `O(K)` 项。另计槽位遍历和实参校验。

项目动态补绑只写本次调用的副本。显式重跑含槽且带查重键的根动作时，还要复制原表以绕过根键。用 [`node --test tests/hosting/host.test.ts`](../../tests/hosting/host.test.ts) 核对共享、切版和原单接续。
