# Just Run 设计依据

## 请求与执行

以下四条都是**候选决策**，尚未正式采纳。按问题读候选了解理由；核对当前行为时，查同一行的使用说明、源码和工作流。

| 问题 | 候选决策 | 当前行为与复核入口 |
| --- | --- | --- |
| 生图 CLI 的一组命令，为什么要拆成公共输入和逐项差异？ | [聚焦重复请求的组织、执行与管理](records/decisions/261215-focus-just-run-on-repeatable-requests.md) | [写请求](../README.md#写请求) · [请求展开](../src/request.ts) · [三镜头预览](../workflows/local.ts) |
| 同图生成十次，哪些工作能只做一次？ | [按调用位置和显式键复用工作](records/decisions/261215-share-calls-by-explicit-key.md) | [绑定插件](../README.md#绑定插件) · [运行时](../src/runtime.ts) · [共享上传](../workflows/generate.ts) |
| 没收到回包，恢复时该查哪个身份？ | [关键保存以外部受理为界](records/decisions/261215-save-intent-and-reconcile-acceptance.md) | [保存和恢复](hosting.md#保存和恢复) · [宿主](../src/host.ts) · [中断恢复](../workflows/recover.ts) |
| 一个站点出错，哪些请求还可以继续？ | [按依赖停发新请求](records/decisions/261215-stop-dispatch-by-dependency.md) | [停发与恢复](hosting.md#按依赖停发与恢复) · [故障状态](../src/faults.ts) · [跨批故障](../workflows/faults.ts) |

调整额度和让出名额见[插件占用](../README.md#占用失败与接续)与 [Generate 分阶段占用](../examples/generate/README.md#按阶段接续)。处理本地文件和外发授权见[传入文件与取件](hosting.md#传入文件与取件)与[上传目标核验](../examples/generate/README.md#配置受信实例)。

## 托管选型

当前进程内限额用[本地调度](../README.md#在当前进程调度)。需要跨客户端共享额度或在终端退出后继续时，读[托管契约](hosting.md)。

[调度中心选型调查](records/investigations/261213-simplify-generate-service.md)是 2026-12-13 形成的正式调查节选。它比较了现成服务和嵌入式队列，解释了为什么批量入队还不足以保证整批接管。调查采用静态对照，其中的断线和重启场景是验收建议。核对当前实现时，分别看[服务回执](../workflows/service.ts)、[快照写入](../src/store.ts)和[原单接续](../workflows/generate.ts)。

## 回读记录

直接打开上面的 Markdown 即可阅读。已安装记录工具时，可在 Just Run 根目录运行以下命令，程序名按安装位置替换。决策集合只有候选，用 `candidates` 查看完整 ID 和正文准备情况；正式调查可通过[派生索引](records/investigations/investigation-index.json)定位。

```text
decision-records --decisions-dir docs/records/decisions candidates
decision-records --decisions-dir docs/records/decisions show-candidate 261215-focus-just-run-on-repeatable-requests
decision-records --decisions-dir docs/records/decisions check
investigation-report --root . --investigations-dir docs/records/investigations show 261213-simplify-generate-service
investigation-report --root . --investigations-dir docs/records/investigations check
```
