# Just Run 设计依据

## 请求与执行

[三镜头请求](../examples/shots.yaml)共用参考图和 5 秒时长，只有 `pull-back` 改为 10 秒。展开后应能分别核对 5、5、10 秒；共同书写不要求顺序执行，也不自动共享结果。改动表达式或执行方式前，先读[聚焦重复请求的候选决策](records/decisions/261215-focus-just-run-on-repeatable-requests.md)。

这条记录仍是候选。核对当前行为见[请求展开](../src/request.ts)、[运行时](../src/runtime.ts)和[本地样例](../workflows/local.ts)。

## 托管选型

只需当前进程内限额时，用[本地调度](../workflows/scheduled.ts)。需要跨客户端共享额度或在终端退出后继续时，读[托管契约](hosting.md)。[调度中心调查节选](records/investigations/261213-simplify-generate-service.md)解释为何批量入队还不足以保证整批接管，以及两种回包丢失为何要分开处理。它记录旧服务的选型条件，不要求本地直接调用启动服务。

- **接管**：对照[宿主](../src/host.ts)与[服务工作流](../workflows/service.ts)，核对同号同内容返回原身份、异内容冲突。旧服务的回执仍由原端解释，查不到记录不能推断上游未受理。
- **恢复**：对照[保存入口](../src/store.ts)与[恢复工作流](../workflows/recover.ts)，检查重启后有上游身份的项只续查，已释放的提交名额与仍占用的在途名额分开计算。原调查的方案比较不能证明本版通过这些检查。

## 调度实现

[调度适配](../src/scheduler.ts)把本批与共享约束映射到不同的具名额度。父调用可以让出额度等子调用；按运行总数提前拦截会把子调用也挡住。内核负责选择与占用，Just Run 解释等待原因、驱动调用、保存身份并核对外部结果。恢复调度快照不能代替外部对账。

[内核运行源码](../vendor/scheduler-core/src/state.ts)随本仓交付。修改调度适配时，按[调度工作流](../workflows/scheduled.ts)检查多批并发、运行中申请与归还额度、父子调用之间的让出和恢复。

## 为什么这样处理重复与中断

以下是实现取舍及其反例，供修改时复核。

| 问题 | 取舍与反例 | 验证入口 |
| --- | --- | --- |
| 写在一起的调用是否共享结果？ | 同一位置再次取值沿用已有调用。不同位置默认独立，只有插件给出相同的键，且实例、版本和授权范围一致时才适合共享。十项请求可以只读一次素材、上传一次，仍须生成十次。一个等待者取消时，其他等待者仍可能需要结果。 | [按需求值](../workflows/local.ts) · [共享上传](../workflows/generate.ts) |
| 哪些信息需要先保存？ | 进度可以合并，发起外部操作的意图和拿到的上游身份决定重启后该做什么。提交已发出但回包丢失时，重放可能产生第二笔订单。有原单号就续查，受理不明时保留现场对账。 | [中断恢复](../workflows/recover.ts) |
| 停发是否代表本项失败？ | 多批共用同一依赖，故障计数随该依赖的回包更新。明确故障可以立即阻止后续提交，连续未知错误负责兜底。旧请求迟到的回包仍用来核对原单，不能替代管理员恢复，也不能重新触发已结束一轮的停发。 | [依赖故障](../workflows/faults.ts) |
| 提交返回后能释放多少额度？ | 提交请求结束即可归还提交额度；上游工作仍在执行时保留在途额度。调整失败保留原占用。父调用等待子调用时可声明让出额度，但其他任务也可能先取得它。发出停止通知后仍需等调用结算。 | [占用与让出](../workflows/scheduled.ts) |
| 相同内容能否直接复用外发结果？ | 把素材交给服务和允许服务向指定目标上传是两次授权。摘要相同只说明内容相同；换发布目标须重核授权和上传结果。查不清原上传是否生效时先核对，避免重复外发。已提交批次按原身份恢复，改参数后用新请求，避免把旧结果关联给新输入。 | [传入文件](../workflows/inputs.ts) · [生成与交付](../examples/generate/README.md) |

## 回读记录

Markdown 可直接阅读。已安装对应记录工具时，在 Just Run 根目录使用以下命令，程序名替换为安装位置的可执行文件。正式调查有派生索引；首条决策仍是候选，使用 `show-candidate`，不为它创建正式索引。

```text
decision-records --decisions-dir docs/records/decisions show-candidate 261215-focus-just-run-on-repeatable-requests
decision-records --decisions-dir docs/records/decisions check
investigation-report --root . --investigations-dir docs/records/investigations show 261213-simplify-generate-service
investigation-report --root . --investigations-dir docs/records/investigations check
```

本仓维护请求与托管判断。若在新版本上复查选型，另记调查并注明版本、条件和观察结果。
