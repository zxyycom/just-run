# Proposal

本计划回应 [#26](https://github.com/zxyycom/just-run/issues/26)：让另一进程断线后能补读托管批次变化，无法连续读取时明确报告缺口。

## Why

乙前后只看到 A。甲可能什么都没做，也可能在乙离线时提交待激活的 B、放行、等其结算再清理。乙连 B 的提交号都没有，无法靠查单发现它。

## Outcome

乙从已处理位置续读，区分当前分支无约定变化、读到变化和历史不连续。B 仍在时能核对原回执，清理后能认出移除，过期后能重建现状。窗口内续读不依赖通知或原进程存活。

## Scope

### Intended Change

Service 将接管、待激活批次首次放行、整批结算和移除与状态一起保存。授权读者用同一尾游标核对现存批次，再分页补读。进度、暂停和改序仍查现状。

### Resulting Impacts

- 快照与增量支持窗口轮转和旧状态升级，发现损坏时拒绝恢复。减少频繁保存时的重复编码和历史索引开销。
- HTTP、Node 源码客户端和 CLI 须区分基线冲突、历史缺口、访问失败与旧服务不支持。保留普通列表、回执、等待、查重和清理语义。
- 说明清理后身份的保留范围、制品与源码入口的区别，以及成组备份和回退时的外发风险。

## Success Criteria

- 对照无变化、B 仍在、B 已清理、事件已轮转四种现场；不同消费进度互不影响。复用 B 的提交号后不混淆两次接管。
- 分页期间并发提交、清理或重启，续读不静默跳过事件。总数不变也能识别换单；无效位置不能返回空页，分叉后同序号不能误接。
- 在状态提交前后分别中断，恢复后事件与批次事实一致。重试读取、原号重放和恢复不产生重复事件或重复外发。
- 单条事件大小和可续读条数有上界，未授权者不可读取；事件不含材料、业务结果、凭据或路径。

## Affected Owners

- [批次事件决策](../../docs/records/decisions/261231-resume-hosted-batch-events.md)与[宿主](../../plugins/service/host/host.ts)的事件窗口、快照和增量存储。
- [服务端](../../plugins/service/server.ts)、[客户端](../../plugins/service/client.ts)、[Remote](../../plugins/service/remote/README.md)、[命令](../../plugins/service/index.ts)与[清单](../../plugins/service/jr.yaml)。
- [Service 入口](../../plugins/service/README.md)下的批次、权限、管理及恢复说明；[源码与制品复跑指南](../../docs/testing/service.md#续读批次事件)。
