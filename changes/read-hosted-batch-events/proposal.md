# Proposal

为 [#26](https://github.com/zxyycom/just-run/issues/26) 规划托管批次事件日志，让断线的另一进程能按上次位置续查。

## Why

乙上次只看到 A。甲可能什么都没做，也可能在乙离线时提交待激活的 B、放行、等其结算再清理。两次列表相同，乙连 B 的提交号都没有。只查现状或比较队列修订无法判别这两种经历。

## Outcome

乙能区分「约定范围内没有变化」「读到变化」和「历史已不连续」。B 仍在时能核对原回执，已清理时能认出移除事实，记录过期时知道必须重新核对。丢通知、读者退出和同一状态重启不改变结果。

## Scope

### Intended Change

按[已采用的方向](../../docs/records/decisions/261231-resume-hosted-batch-events.md)在 Service 记录批次接管、待激活批次放行、整批结算与移除。提供授权的分页续读、建立起点和重新同步步骤。首版不覆盖每次进度、调度变动或所有暂停原因。

### Resulting Impacts

宿主保存和恢复须同时核对事件与状态。服务端、Node 调用方和批次命令要能识别缺口和旧服务，运维说明要交代保留范围、升级与备份。保留已有回执、等待、查重和清理语义。

## Success Criteria

- 对照无变化、B 仍在、B 已清理、事件已轮转四种现场；不同消费进度互不影响。复用 B 的提交号后不混淆两次接管。
- 分页期间并发提交、清理或重启，续读不静默跳过事件。旧游标不适用时不能返回表示无事发生的空页。
- 在状态提交前后分别中断，恢复后事件与批次事实一致。重试读取、原号重放和恢复不产生重复事件或重复外发。
- 事件条目和保留总量有上界，未授权者不可读取；事件不含材料、业务结果、凭据或路径。

## Affected Owners

[Host](../../plugins/service/host/host.ts)、[快照和增量](../../plugins/service/state/snapshot.ts)、[存储](../../plugins/service/state/store.ts)、[服务端](../../plugins/service/server.ts)、[客户端](../../plugins/service/client.ts)、[命令](../../plugins/service/index.ts)与[服务测试](../../docs/testing/service.md)。
