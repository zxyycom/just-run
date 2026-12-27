# Design

在请求展开后共用槽位判断，把读取、补件和提交留给有相应权限的调用方。

## Context

[命令决定何时读取](../../docs/records/decisions/261222-let-commands-read-external-inputs.md)。
本地和批次命令共用 `readInvocation`；批次命令仅在指定 `--inputs` 时将基准目录和同一个 stdin 交给提交端。

[Remote](../../plugins/service/remote/package.json) 和 [Inputs](../../plugins/inputs/package.json) 已共同依赖 Contracts 和 DSL。
按[入口独立性](../../docs/records/decisions/261226-verify-independence-per-entry.md)，Remote 不应为识别输入安装附件处理依赖，Inputs 也不应依赖网络客户端。

## Goals / Non-Goals

按[提交与交接分工](../../docs/records/decisions/261218-separate-submission-from-input-transfer.md)共用判断，不合并授权策略。
保留 `readCommandInput`、`readInvocation`、`/stdin`、`prepareInputs`、`Resolvers`、`InvalidSlots` 和提交入口。不新增包或注册机制。

## Decisions

### Intended Change

1. **读请求。** [invocation.ts](../../plugins/inputs/invocation.ts) 保留请求、基准和流身份。
   拆开 [source.ts](../../plugins/inputs/source.ts) 的文本与附件处理。读取文本只需认领流、解码和限长；读取附件才计算摘要或暂存二进制。
2. **查槽表。** 通道先用 `requestRoot` 检查外层。显式启用交接或命中来源键才查一次 `/slots`，保留 `X-Just-Run-Slots: opaque`。
   初筛与槽内分类共用一份来源定义：`$file` 指路径或 stdin，`$eagle`、`$library` 需同名解析器。初筛不授予读权限。
3. **判位置。** 共用 `inputPaths` 校验数组和 `{slots, opaque}` 两种表项。各端展开一次，再用 `nested` 查找可达位置。
   槽位重叠时止于最近调用，子动作只认自身声明。记录任务号、转义路径和替换位置，不执行动作、解析 ID 或读附件。

交接判断复用[通用槽位](../../plugins/contracts/slots.ts)和已有值工具，可在已有包中选轻量独立子路径供两端导入。
具体来源名只在交接逻辑中定义，通用值、DSL 和通用槽位规则均不感知这些名称。

### Resulting Impacts

- [Remote](../../plugins/service/remote/remote.ts) 仅从检查副本去掉 `schedule`，用 `expandUnscheduled` 展开。
  遇到可达本地输入就拒绝，否则原样发送调度和引用，不加载执行器或内核。
- [Service 源码客户端](../../plugins/service/client.ts) 普通和待激活提交均按 `inputBase` 决定交接，即使按地址连接也一样。
  进入 `prepareInputs` 后，有 `schedule` 才做完整调度校验。未传基准时只检查，通过后返回原请求。
- [Inputs](../../plugins/inputs/inputs.ts) 先核准整批路径参数、解析器和 stdin 归属，再读取原件。
  全部可读且替换后的 JSON 未超限，才按摘要补件。提交实际任务和调度，不夹带未用定义。
- 坏槽表按协议错误保留 HTTP 状态；缺绑定、未授权或本地失败不附槽表状态。按原提交号区分作业 PUT 前拒绝与发出后受理不明。

## Risks / Trade-offs

- 初筛至多遍历请求一次，允许误中后多查一次槽表，不能据此拒绝或读取。基准目录只定位文件，不限制路径范围。
- [文档入口](../../plugins/dsl/document.ts) 可读请求文件。隔离检查应针对附件实现和实际读取，不以是否导入 `fs` 代替。

## Open Questions

无。若共享需穿透私有文件、破坏旧导出或放宽独立依赖限制，先报告无法满足的调用场景。

## 验收记录

Linux x86_64、Node 24.18.0 / 26.8.2、Bun 1.4.4。按[提交与交接分工](../../docs/records/decisions/261218-separate-submission-from-input-transfer.md)核对改前、改后行为。

- 源码从 Contracts 的独立子路径共用槽表和位置判定，未加依赖。Inputs 独立使用不带网络客户端，Remote 按值提交不带 Service 或内核。
  隔离复跑三个插件的 README 示例，只有 show 的 src 被识别，label 保留为数据。
- `node --test` 复跑请求读取、附件、本地执行、地址和 Service 客户端 25 项全过，连同文档与 Manager 独立测试共 33 项。
  改前读取文本会命中附件加载拦截，改后只有二进制路径命中。标准输入只读一次；授权或调度失败时不解析、不补件。
- 回环比较 58 次提交，另 6 次边界观察与原行为一致。普通输入无基准不查槽，有基准查一次。父子槽、opaque 和变体控制可达性；
  表损坏保留 HTTP 状态，未绑定不附该状态。Remote 将调度留给服务，Inputs 进入准备流程后检查调度。
- `node tests/service/service-client.integration.ts` 与 `node tests/service/service.integration.ts` 在临时服务通过，覆盖旧声明、槽内授权、取回字节、断流清理、受理不明按原号续查。
  `bun run gate --scope execution --scope service` 12 项全过。未改部署，完整制品另由组合验收覆盖。
