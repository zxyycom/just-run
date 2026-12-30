# JR 性能测量

先确定[要比较的工作量](#核对工作量与性能)，再从下表选源码命令。行为正确性按[测试策略](../testing/strategy.md#维护与复跑)另验。

## 核对工作量与性能

按[性能决策](../records/decisions/261219-analyze-cost-before-tuning.md)固定输入，先对齐业务结果、约定的次序和外部副作用次数。改变规模时，分开数一次准备、每次调用、变更失效和清理的工作，再比较耗时、内存与尾延迟。推导最坏路径和选择对照见[性能分析与优化](../../.agents/skills/performance-optimization/SKILL.md)。

按[源码准备](setup.md#从本仓运行)检出配套内核、恢复开发依赖，保留相对布局，在 JR 根目录运行。`measure-runtime` 需可用回环端口；媒体测量还需[外部工具](../testing/native-process-cost.md#复跑四类媒体测量)。

| 想测什么 | 在仓库根目录运行 | 子进程读取的源码入口 | 从哪里读结果 |
| --- | --- | --- | --- |
| [启动自检](../../requests/measure-startup.yaml) | `bun run just-run measure-startup` | [launcher/main.ts](../../plugins/launcher/main.ts) | `iterations: 3` 和毫秒摘要 |
| [运行库入口与交接](../../requests/measure-runtime.yaml) | `bun run just-run measure-runtime` | [entrypoints-cost.ts](../../plugins/runtime/benchmarks/entrypoints-cost.ts)、[handoff-cost.ts](../../plugins/runtime/benchmarks/handoff-cost.ts) | 按任务 `id` 找 `entrypoints` 和 `handoff`，读 `result.stdout` |
| [额度争用](../../requests/measure-execution.yaml) | `bun run just-run measure-execution` | [quota-contention.ts](../../plugins/execution/benchmarks/quota-contention.ts) | `stdout` |
| [保存与系统采样](../../requests/measure-service.yaml) | `bun run just-run measure-service` | [persistence-cost.ts](../../plugins/service/benchmarks/persistence-cost.ts)、[system-monitor.ts](../../plugins/service/benchmarks/system-monitor.ts) | 按任务 `id` 找 `persistence` 和 `monitor`，读 `result.stdout` |
| [媒体进程复用](../testing/native-process-cost.md) | `bun run just-run measure-native-process` | [native-media.ts](../../plugins/native-process/benchmarks/native-media.ts) | `stdout` |

启动通过回调执行源码自检，其余场景由各领域工作区加载[子进程探针](../../plugins/extensions/development-probes/README.md#在独立子进程中运行测量)。每个场景使用独立临时工作区；子进程非零退出会使请求失败。交接测量的服务诊断看与 `stdout` 同级的 `stderr`。

这五组命令只支持从源码调用。[根清单](../../jr.yaml)以 `dev: true` 排除测量项目；直接构建它们或编入固定组合时，[资源准备](../../plugins/build/docs/resources.md)会拒绝交付并提示源码命令。

## 入口与重复调用

- **启动**：在三个独立临时目录中各启动一次源码入口，核对 `global-jr check` 成功。[计时](../../plugins/extensions/development-probes/README.md#如何解读计时)含回调、工作区准备、进程启动和清理。
- **运行库入口**：`runtimeBench.entrypoints` 分别在有、无共享额度时调用 `openActions`。`calls: 1` 包含打开动作清单及首调，`calls: 100` 只计后续调用。
  - 按 `environments`、`declarations`、`reads`、`schedulers`、`connections` 定位环境创建、清单展开、文档读取、调度器创建和连接。
  - 调用次数只说明工作量，行为另用[定向加载](../testing/runtime.md#项目与常驻应用)核对。
- **包外对照**：准备 pnpm 11.9.0 和 Bun，运行 [`node tests/service/embed-runtime.integration.ts --cost`](../../tests/service/embed-runtime.integration.ts)，在[包外消费](../testing/runtime.md#打包和消费-node-库)基础上测导入、准备、首调和重复调用。
  - `firstMs` 用毫秒，`stableUs` 用微秒。分开看稳态堆、RSS 和关闭后的堆。

## 准入与保存成本

**争用**：`executionBench.contention` 对照 64 和 256 项争用一份 GPU 时的重试次数和候选检查量。[日常测试](../../tests/scheduling/quota-usage.test.ts)另验撤销后的重试通知和额度变化时的补位。

- 两组的 `grants` 都应等于 `count`，最终占用归零。排队组按登记顺序获配，`attempts` 等于登记数。立即尝试组用 `attempts − grants` 数重试次数；[重试通知](../../plugins/execution/docs/context.md#占用失败与接续)不保证顺序。
- `checksIncludingInitial` 包含初次派发；[内核队列样本](../../vendor/scheduler-core/workflows/README.md#组合与等待)的 `checks` 从初次取票后起算，不能直接相减。

**保存**：`serviceBench.persistence` 对同一串保存输入比较 64 行与 512 行历史。先核对重开后的内容相同，再读以下数据：

- `fullBytes` 与 `deltaBytes` 比较 16 次更新；`fullTotal` 和 `deltaTotal` 还计初始快照，后者另计关闭时写出的完整快照。
- 编码和保存耗时跳过前 3 次更新后取中位数，`reopenMs` 是单次重开。写入减少不代表宿主省去了构造和比较完整快照的成本。实际外发与恢复另见[宿主验收](../testing/scheduling.md#验证保存和恢复)。

**系统采样**：单独测量时，把 `run: {$serviceBench.monitor: {}}` 通过标准输入交给 `bun run just-run run -`，读首项的 `result.stdout`。

临时宿主运行 System Monitor，读者进程断开后重连。两组都应有 `batches: 1`、`reconnected > disconnected`，只有 `watch` 组的 `reports` 大于零。

### 用小输入区分重复工作

候选检查数或日志大小解释不了成本时，用[同池脚本和插桩对照](_resources/performance/scheduling.md#用小输入区分重复工作)分开数互等登记、重试通知和增量恢复。任务已清理或等待者已退出时，按[生命周期调查](../records/investigations/261223-check-scheduling-lifetimes.md)核对重开前的落盘状态与仍被持有的回调。

### 何时重查调度策略

先查目标是否曾满足获配条件。比如轮流归还后立即取回，队首要的两份 GPU 可能从未同时空闲。用[边界样本](_resources/performance/scheduling.md#何时重查调度策略)区分等待、漏通知、停滞归因和重放成本，再决定是否调整策略。

### 批量控制和改边

比较[许可传播、差异编辑和批量暂停](_resources/performance/scheduling.md#批量控制和改边)时，分开计实际读边、输入引用与保存次数。逐项操作有多次独立受理，不能替代整体校验和按操作号重放。

### 复核历史样本

[优化前的调查和探针](../records/investigations/261223-trace-local-scheduling-costs.md#调查范围与复核)与[历次报告及前后计数](_resources/performance/scheduling.md#复核历史样本)各有对应的 JR 和内核版本。复跑要保留两仓 Git 历史，在对应版本插桩；旧读数只说明当时输入下的工作量。

## 测量交接与绑定成本

`measure-runtime` 默认用同一个[宽度判断函数](../../examples/video-size/tools/check.mjs)对照本地函数、原生命令和临时回环服务。无需视频文件或 `ffprobe`。

三条路径各调用 3 次，提供方依次收到 `["1920"]`、`["1280"]`、`["0"]`，应分别达标、低于下限和拒绝。

要追加交接成本对照，把 `run: {$runtimeBench.handoff: {cost: true}}` 通过标准输入交给 `bun run just-run run -`，读首项的 `result.stdout`。

保存环境和输出，按各组预热、样本数、P50、P95 和范围比较；吞吐按计时段串行换算。

| 对照 | 如何读数 |
| --- | --- |
| 回执 | 查询同一已完成批次，另计终端 JSON 再编码和解析。固定第二项排队，统计 1 次或 4 次查询加一次完整终态的 JSON 字节。`projectedStatusThenFullBytes` 是只查状态再取全量的推算，现有接口仍返回完整回执 |
| [子进程](../../plugins/runtime/benchmarks/support/handoff-probe.mjs) | 逐行 JSON，分别跑空操作和宽度判断。每次启动与复用进程各调用 7 次，首调预热；前者总耗时含启动，后者单列启动。写入、读回（含业务）、解码和验收分列，不含进程退出 |
| [编码与 Worker](../../plugins/runtime/benchmarks/support/handoff-measure.ts) | JSON 与 `node:v8` 只测本地字节往返。单读者比较复制与转移，双读者比较两份复制与一次复制到共享缓冲。`copyBytes` 按消息语义算，`readBytes` 仍计每个读者的遍历。它们不是 JR 新增的传输协议 |

**增量读取**依赖已知的顶层替换；内存提供方写入仍准备完整快照，消费者还须核对修订，内容校验也可能遍历整表。日常用 [`node --test tests/execution/handoff.test.ts`](../../tests/execution/handoff.test.ts) 核对漏报后的快照补读次数和下一轮的补丁结果。

### 绑定表与派发

分开核对[目录](../../plugins/service/state/catalog.ts)、[派发](../../plugins/service/host/host.ts)与[调用](../../plugins/execution/runtime.ts)。同一修订有 `A` 个可见绑定、`B` 批普通提交时，快照的绑定表和批次引用共 `O(A + B)` 项。切版或授权范围不同要另计各份修订；完整快照仍保存批次、调用和结果。

普通托管派发时，无槽根动作只需自身；声明槽位或回调的根动作保留原可见范围，供替换实参解析新目标。固定表可共享，每项按实际取用的不同绑定数 `K` 隔离插件接收者，复制 `O(K)` 项。另计槽位遍历和实参校验。

项目动态补绑只写本次调用的副本。显式重跑含槽且带查重键的根动作时，还要复制原表以绕过根键。用 [`node --test tests/hosting/host.test.ts`](../../tests/hosting/host.test.ts) 核对共享、切版和原单接续。
