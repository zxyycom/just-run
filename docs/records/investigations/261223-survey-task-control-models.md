---
title: "动态任务控制：现成工作流能接管什么，调度内核能省下什么"
id: "261223-survey-task-control-models"
formedAt: "2026-12-23T05:58:25Z"
question: "跨提交控制具体执行、解除重叠约束和批量改边时，哪些能力可直接复用，哪些事实必须由 JR 或内核保留？"
tags:
  - "embedding"
  - "hosting"
  - "just-run"
  - "recovery"
  - "task-scheduling"
relations: []
---

## 形成时背景

三个镜头一起交，重跑第二个，再把这次重跑和另一单的一个镜头一起暂停。两项可能复用同一次上传，也可能受不同的额度限制。哪几项一起交、这次选了谁、谁还需要上传，答案可以完全不同。

JR 已确定[重跑沿用任务身份、具体执行另行识别](../decisions/261223-identify-tasks-across-executions.md)，尚未落地。当前[插队等待](../../../plugins/service/docs/operations/queue.md#插队激活)仍以来源整批结算为解除条件。

## 调查目的

在[宿主核实业务事实、被动内核管理准入](../decisions/261222-use-core-queue-for-hosted-admission.md)的分工下，比较直接接入工作流、复用现有操作和借鉴其他领域的做法。判断标准是能删掉哪段重复工作，以及哪个反例会让替换失效。

## 调查范围与依据

- 2026-12-23 核对下列项目的官方文档和源码。外部工作流与调度系统只作静态对照，未安装或运行；接入成本与适用性是据此作出的判断。
- 本地实测：JR `bd86162`、scheduler-core `83bd051`，Linux x86-64，Node.js 26.8.2、SQLite 3.53.4。在 JR 根目录用 `node --input-type=module` 分别调用 [State](../../../vendor/scheduler-core/docs/resources/state.md) 和 `node:sqlite` 的内存数据库。恢复指从 JSON 往返的快照和增量新建 State，或向同初态的另一数据库应用变化；未启动宿主、模拟断电或测量耗时。

## 调查结果与边界

**可先用现有内核省掉一次操作中的逐项下发；本轮未找到能原样接替 JR 托管与内核准入的引擎。** 整组校验、停止和等待已有入口。只传变化的边有现成办法，但需要改变关系表示；只保存边的净变化，甚至会在恢复后发错第一张票。

### 能把整个流程交给同进程的库吗？

**若工作本来就分步骤、能在指定位置停下来，Mastra 接近可直接使用。** 在应用内定义工作流，配[文件型 libSQL](https://mastra.ai/docs/storage)可在单机保存步骤快照，无须另开数据库服务。步骤主动 `suspend()` 后，可按 [runId、步骤路径和迭代下标](https://mastra.ai/docs/workflows/suspend-and-resume#identifying-suspended-executions)续跑，能省掉组合动作自行保存断点、定位并行分支的代码。路径只在该次运行中定位步骤；不能据此控制另一单的执行。即使用支持运行租约的存储，[接管过期租约](https://mastra.ai/docs/workflows/overview#restarting-active-workflow-runs)能拒绝旧执行者继续保存，却可能让同一步再执行一次。若步骤是已被上游受理的生成请求，仍须按原号对账。

**若愿意引入 PostgreSQL，DBOS TypeScript 更接近托管替代。** [SDK 嵌入应用，系统库依赖 PostgreSQL](https://docs.dbos.dev/typescript/integrating-dbos)。它能按[执行 ID 查重和接续](https://docs.dbos.dev/typescript/tutorials/workflow-tutorial#workflow-ids-and-idempotency)、[一次取消多个 ID，可选递归取消子工作流](https://docs.dbos.dev/typescript/reference/methods#dboscancelworkflows)，并同时限制[队列和分区并发](https://docs.dbos.dev/typescript/tutorials/queue-tutorial)。若只需每项占一个名额、每项属于一个分区，可不自建这两级并发控制。

但把任务身份当执行 ID 会把重跑当查重；[fork 换 ID，rewind 则改写原执行](https://docs.dbos.dev/typescript/tutorials/workflow-management#forking-workflows)。若让已占唯一并发位的旧工作流等待同队中的紧急项，后者可能永远拿不到位置：[普通等待可能占位，释放位置的挂起另有条件](https://docs.dbos.dev/typescript/tutorials/workflow-tutorial#suspending-workflows)。多目标取消也不证明在途步骤已经停止。把这些工作流再套在现有准入外面，仍要协调谁先取位、谁确认释放。

### 一起选中，是否意味着一起解除？

[Linux cgroup v2](https://docs.kernel.org/6.7/admin-guide/cgroup-v2.html) 的 `cgroup.freeze` 影响后代和后来移入的进程；子组自行解冻不能绕过冻结的祖先。适合“进入这个范围就受限”。[Kubernetes 调度门](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-scheduling-readiness/)则允许在创建时设多个条件，任意顺序逐个移除，建好后不能追加。适合“批准条件一开始就已知”，不适合给已排队的旧项临时追加等待。

在 JR 可用三个问题比较候选语义，未必需要新的分组对象：

- 暂停选中的 `b2` 和 `x1`，后来重跑的 `b3` 也要暂停吗？若不要，固定这次的执行引用；只恢复 `b2` 不必回查整份提交。若是持续停发，后来要求同一开关的初次申请也要受限。[现有内核](../../../vendor/scheduler-core/docs/resources/state.md#控制与清理)就区分 `pause(ids)` 和 `setCondition`。
- 手动暂停和两次插队都挡着 `b2`，解除一次插队后能放行吗？不能。可借鉴独立移除条件，但要保留来源；单一布尔值无法回答还欠谁的解除。
- 两个镜头共用一份 CPU，是否等于各给一份？不等于。[共同计入同一额度池](../decisions/261218-compose-resources-in-scheduler-core.md)就能表达；额度成员不必等同于暂停范围。进程冻结也不等于 JR 停止新增占用，在途工作仍可归还。

### 两个位置共用一次上传，撤掉一个时谁应当停止？

[DBOS 队列去重](https://docs.dbos.dev/typescript/tutorials/queue-tutorial#deduplication)可返回已有工作流的句柄；完成后释放去重 ID。拿到相同句柄不等于有两个可独立结算的需求方。[Dask 调度器](https://distributed.dask.org/en/stable/scheduling-state.html#distributed.scheduler.TaskState.waiters)另记要求保留结果的客户端 `who_wants` 和仍需该结果的下游任务 `waiters`，两者都空才可释放或遗忘。可借鉴的是分别跟踪需求，不是用客户端连接寿命决定托管任务寿命。

例如左右两项共用上传，右项确认退出，观察右项结束的清理可以继续，要求右项成功的后继不能继续；左项仍需上传。只保留一张上传票或一个总引用数，都答不出哪条后继满足条件。[JR 运行时](../decisions/261215-share-calls-by-explicit-key.md)仍需核对共享资格、独立结算，最后一个需求退出才通知停止，实际结束后才释放占用。

**可省的部分**：[宿主的 blockFor、releaseIfSettled](../../../plugins/service/host/host.ts)逐项调用[适配层 control](../../../plugins/execution/scheduling/scheduler.ts)。若一次操作允许一次修订，可先更新所有位置的暂停来源和需求，再按实际工作去重，只把需要改变的待发申请一次交给 `pause(ids)` 或 `resume(ids)`。这样可删掉逐位置下发和对同一工作反复判定的步骤；不能省掉在途调额核对，也不能把原来已分别确认的请求改成一次。

### 旧计算只等紧急计算，为什么不必另做一种抢占？

Slurm 的 [afterany 和 afterok](https://slurm.schedmd.com/sbatch.html#OPT_dependency)区分等结束与等成功，提交后仍可修改依赖。[指向数组编号](https://slurm.schedmd.com/job_array.html)会等整组，用元素编号则只等指定工作。这与把紧急计算 `main` 排在 `old` 前面不同：前者缺资源时，后者仍可能被选中。

**内核实测**：先登记 `old`，再用[一次 edit](../../../vendor/scheduler-core/docs/resources/state.md#编辑任务图)加入 `main、report`，让 `old、report` 各自观察 `main`。两个新项各要求一个未开的开关。初次无票；恢复后只开计算开关，取出 `main`，带在途票再次恢复，仍无第二张票。按原 `run` 确认 `main` 失败后，下一张票是 `old`，报表仍等自己的开关。另试让两项互相观察，整次拒绝，快照不变。

若每项恰好对应独立待发申请、内核结算与业务确认一致，直接改边即可省去“盯整单，再逐项恢复”。若 `main` 是共享调用的一个等待者，或旧项已在执行、还要限制新增占用，这两个前提就不成立。现有整单等待也不能悄悄缩成单项等待。

### 一组微调，哪些数据可以抵消？

**先分清哪一次操作。** 实测 B 依赖 A 成功，`stop([A,B])` 得到两项主动停止；先停 A 再停 B，B 已被阻断。即使把两个单项调用包在同一数据库事务里，若第一步已传播阻断，第二步也不会自动改成整组语义。

**只传变化的边，不传所有旧边。** [Node SQLite 会话](https://nodejs.org/api/sqlite.html#databasecreatesessionoptions)能按主键捕获和回放[行的净变化](https://www.sqlite.org/sessionintro.html#changeset_construction)。本轮只把观察关系放入内存库，每个引用位置一行：

```sql
CREATE TABLE edge(dst TEXT NOT NULL, slot INTEGER NOT NULL, src TEXT NOT NULL, PRIMARY KEY(dst, slot));
CREATE INDEX rev ON edge(src, dst);
```

先为 K 个目标 `t0…` 各登记 D 个前置 `p0…`，槽号从 0 开始。再开会话，一次事务给每项追加 `(目标, D, 'main')`。向同初态库应用 `changeset()`，与恢复后的 State 逐项核对正查和反查，结果相同。

| 目标 K | 原有前置 D | State 编辑增量内的观察引用数 | 仅边表的 SQLite 变化字节数 |
| ---: | --- | --- | --- |
| 8 | 0 / 8 / 64 | 8 / 72 / 520 | 178 / 178 / 178 |
| 32 | 0 / 8 / 64 | 32 / 288 / 2,080 | 704 / 704 / 704 |

这里只看各列随 D 的变化，不能拿两种单位算提速。若已有这样的表，可直接用会话省掉行差异编码；当前内核没有这张表。另建一份还要同步、维护索引，插到中间也可能要改很多槽号。样本未计验环、排序、持久化或维护成本。

**净变化不是历史。** 另取队列 `t0, t1, main`，先提交 `t0` 观察 `main`，再提交撤回。空边表中先插入再删除 `('t0', 0, 'main')`，每次单开会话各得到 31 字节，跨两次提交的同一会话得到 **0 字节**。State 修订却从 1 到 2 再到 3；按两份增量恢复，队序为 `t1, main, t0`，首票是 `t1`。只看最初快照，首票是 `t0`。即使没有中间查询，也不能把已确认的两次操作相消。

**派生计算可以另算。** TypeScript 库 [D2TS](https://github.com/neondatabase/electric-d2ts#multiset-as-a-changeset)以正负计数表示增删，[按版本收齐再合并](https://github.com/neondatabase/electric-d2ts/blob/main/packages/d2ts/src/operators/consolidate.ts#L14-L49)。例如两处引用同一前置，撤一处是 2 变 1，不是删除成员。可用它试算“还有几个未结束前置”，不必自行发明增量计数；若只维护这一个数，接入整条数据流还得维护额外状态和版本进度。即使只延后重算就绪，也须让结算传播、预演和准入读到相应修订的结果，不能只保证点查正确。

### 重启后，怎样判断下一步是继续、重试还是保留等待？

先按[检查点和连续增量](../decisions/261219-checkpoint-host-state-with-deltas.md)核对已受理的目标、仍有效的限制、队序、申请与票据，再用[原绑定](../decisions/261216-freeze-hosted-bindings-per-submission.md)和[上游受理依据](../decisions/261215-save-intent-and-reconcile-acceptance.md)核实实际工作。控制回包丢失不能重选一遍“当前匹配项”；已保存停止意向也不代表上游已停。受理不明时保留原尝试和适用占用，不重发。

本轮没有验证外部引擎与 JR 原单、制品和故障恢复的互换性。要改变上述判断，最有区分力的证据是：替换后能删掉哪一份事实维护，并且在共享者退出、上游回包丢失和两次相反改边后，仍能核对同样的结算、外发次数和下一张票。
