# Just Run 设计记录

以下四份记录是**候选决策**，尚未正式采纳。按问题查设计理由，核对当前行为时以本仓说明、源码和工作流为准。

| 问题 | 候选决策 | 当前行为与复核入口 |
| --- | --- | --- |
| 为什么把重复请求拆成模板和差异？ | [聚焦重复请求的组织、执行与管理](records/decisions/261215-focus-just-run-on-repeatable-requests.md) | [写请求](../README.md#写请求) · [请求展开](../src/request.ts) · [三镜头预览](../workflows/local.ts) |
| 哪些调用能跨项复用？ | [按调用位置和显式键复用工作](records/decisions/261215-share-calls-by-explicit-key.md) | [调用复用](plugins.md#嵌套调用与复用) · [运行时](../src/runtime.ts) · [共享上传](../workflows/generate.ts) |
| 没收到回包，恢复时该查哪个身份？ | [关键保存以外部受理为界](records/decisions/261215-save-intent-and-reconcile-acceptance.md) | [保存和恢复](hosting.md#保存和恢复) · [宿主](../src/host.ts) · [中断恢复](../workflows/recover.ts) |
| 一个站点出错，哪些请求还可以继续？ | [按依赖停发新请求](records/decisions/261215-stop-dispatch-by-dependency.md) | [停发与恢复](hosting.md#按依赖停发与恢复) · [故障状态](../src/faults.ts) · [跨批故障](../workflows/faults.ts) |

## 托管选型

[调度中心选型调查](records/investigations/261213-simplify-generate-service.md)是 2026-12-13 的正式调查节选。它静态比较了现成服务和嵌入式队列，说明批量入队与整批接管的区别。断线和重启场景是验收建议。当前托管行为见[托管说明](hosting.md)、[服务回执](../workflows/service.ts)、[快照写入](../src/store.ts)和[原单接续](../workflows/generate.ts)。
