# JR 性能测量

[文档导航](../document-navigation.md) · [复跑入口](guide.md#维护与复跑) · [性能分析与优化](../../.agents/skills/performance-optimization/SKILL.md)

从 JR 根目录运行。按[项目决策](../records/decisions/261219-analyze-cost-before-tuning.md)先对齐业务结果、次序和副作用，再比较同一场景的工作量。以下命令分别测不同路径。

## 入口与重复调用

- [`node workflows/entrypoints-cost.ts`](../../workflows/entrypoints-cost.ts) 对照有无共享额度的 `openProject` 调用。第一组包括打开项目及首调，第二组只计后续 100 次。读 `environments`、`declarations`、`reads`、`schedulers` 和 `connections`，分别定位环境创建、清单展开、文档读取、调度器创建和连接。调用次数只说明工作量，行为另用[定向加载](../testing/runtime.md#项目与常驻应用)核对。
- [`node workflows/embed-runtime.ts --cost`](../../workflows/embed-runtime.ts) 在[包外消费](../testing/runtime.md#打包和消费-node-库)基础上测导入、准备、首调和重复调用。注意 `firstMs` 用毫秒，`stableUs` 用微秒；区分稳态堆、RSS 和关闭后的堆。需 pnpm 11.9.0 和 Bun。

## 准入与保存成本

- **争用**：[`node workflows/quota-usage.ts`](../../workflows/quota-usage.ts) 对照重试和排队。先核对获配顺序、`grants` 与最终占用，再读 `attempts`、`checksIncludingInitial`。后者包含初次派发；[内核队列样本](../../vendor/scheduler-core/workflows/README.md#组合与等待)的 `checks` 从初次取票后起算，两者不能直接相减。
- **保存**：[`node workflows/persistence-cost.ts`](../../workflows/persistence-cost.ts) 对同一串保存输入比较 64 行与 512 行历史。先核对重开后的内容。稳态比较 `fullBytes` 与 `deltaBytes`，含初始和关闭快照的总量看 `fullTotal` 与 `deltaTotal`。编码和保存耗时取中位数，`reopenMs` 是单次重开。减少写入不等于省去宿主构造和比较完整快照的成本，实际外发与恢复另见[宿主验收](../testing/scheduling.md#验证保存和恢复)。

### 一次选择与关系微调

- **宿主控制**：按[执行控制工作流](../../workflows/host-executions.ts)准备隔离宿主，暂停资源池，等 N 项都入队。从同一初态分别发一次含 K 个引用的 `controlExecutions` 和 K 次原单逐项 `control`。对照直接回执条数、编码字节、通知和实际保存方式；重开后核对恰好 K 项暂停、其余项不变、插件未进入。前者有一次共同受理和一个续查号，后者有 K 次独立决定；不能用后者模拟前者的失败或重放语义。
- **关系微调**：从内核目录运行 [`node workflows/bulk.ts`](../../vendor/scheduler-core/workflows/bulk.ts)，比较一次替换和一次增量编辑。固定 K 改变旧关系数 D，再固定 D 改变 K，核对正反查、增量回放和下一次获配。旧列为空时差异的额外字段可能更贵；已有合法次序与需修复队序的场景分开量。输入和增量只携带新引用，不代表内存中无需重建旧列或检查整队。

## 测量交接与绑定成本

在仓库根运行 [`node workflows/handoff-cost.ts`](../../workflows/handoff-cost.ts)。同一个[宽度判断函数](../../examples/video-size/tools/check.mjs)分别调用本地函数、原生命令和临时回环服务。每条路径各执行 3 次，核对提供方收到的字符串数组、等于下限、低于下限和无效宽度的结果。无需视频文件或 `ffprobe`。

运行 `node workflows/handoff-cost.ts --cost` 追加以下对照。保存运行环境和输出，按各组的预热、样本数、P50、P95 和范围比较；吞吐按计时段串行换算。

| 对照 | 如何读数 |
| --- | --- |
| 回执 | 查询同一已完成批次，另计终端 JSON 再编码和解析。固定第二项排队，统计 1 次或 4 次查询加一次完整终态的 JSON 字节。`projectedStatusThenFullBytes` 是只查状态再取全量的推算，现有接口仍返回完整回执 |
| [子进程](../../workflows/support/handoff-probe.mjs) | 逐行 JSON，分别跑空操作和宽度判断。每次启动与复用进程各调用 7 次；前者总耗时含启动，后者单列启动。写入、读回（含业务）、解码和验收分列，不含进程退出 |
| [编码与 Worker](../../workflows/support/handoff-measure.ts) | JSON 与 `node:v8` 只测本地字节往返。单读者比较复制与转移，双读者比较两份复制与一次复制到共享缓冲。`copyBytes` 按消息语义算，`readBytes` 仍计每个读者的遍历。它们不是 JR 新增的传输协议 |

**增量读取**另看 [`node workflows/handoff.ts`](../../workflows/handoff.ts) 的完整快照读取次数和收到的变化字段数。它依赖已知的顶层替换；内存提供方写入仍准备完整快照，消费者还须核对修订，内容校验也可能遍历整表。

### 绑定表与派发

分开核对[目录](../../src/catalog.ts)、[派发](../../src/host.ts)与[调用](../../src/runtime.ts)。同一修订有 `A` 个可见绑定、`B` 批普通提交时，快照的绑定表和批次引用共 `O(A + B)` 项。切版或授权范围不同要另计各份修订；完整快照仍保存批次、调用和结果。

普通托管派发时，无槽根动作只需自身；声明槽位或回调的根动作保留原可见范围，供替换实参解析新目标。固定表可共享，每项按实际取用的不同绑定数 `K` 隔离插件接收者，复制 `O(K)` 项。另计槽位遍历和实参校验。

项目动态补绑只写本次调用的副本。显式重跑含槽且带查重键的根动作时，还要复制原表以绕过根键。用 [`node workflows/host.ts`](../../workflows/host.ts) 核对共享、切版和原单接续。
