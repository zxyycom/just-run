# Design

宿主把最近的批次事件与状态一起提交。读者各自保存游标，执行恢复仍以托管状态为准。

## Context

进程通知会丢，队列修订用于改序，[恢复增量](../../docs/records/decisions/261219-checkpoint-host-state-with-deltas.md)会合并。三者都不能让断线的读者发现已移除的批次。

## Goals / Non-Goals

读者用事件的 `id` [查回执](../../plugins/service/docs/requests/batches.md#根据回执继续)，仅在 `submissionId` 相符时取结果。重跑可沿用任务身份，但属于新接管。
续读不依赖推送或 Events 上报，不改变内核准入，不做永久审计或派发重放。

## Decisions

### Intended Change

[宿主](../../plugins/service/host/host.ts)一次可提交多条事件。回执保留期间，原样重放提交或激活不重复记。

| 事件 | 登记与提交点 |
| --- | --- |
| `accepted` | `registerBatch` 登记新批。普通和待激活提交随 `submit`，触发随 `publish` 中的规则进度，重跑随 `rerun` 保存 |
| `activated` | 待激活批次首次放行，随 `activate` 保存后才允许派发 |
| `settled` | `recordOutcome` 确认最后一项终态，随在线结算、停止或恢复时的 `settle`／`stop` 保存。`unconfirmed` 不算终态 |
| `removed` | 通过清理检查后，随 `cleanup` 移除回执 |

[事件窗口](../../plugins/service/host/batch-events.ts)保留最近 512 条及淘汰前沿。事件仅含 `sequence`、`cursor`、`kind`、`id`、`submissionId`。序号定位，边界另有独立随机标识。
新增与轮转随快照保存，确认后才可见。清理回执后身份仍可读至轮转，旧备份可能保留更久。提交号勿含秘密。

1. **建立基线**：`batch events` 取尾，各页 `batch list --at` 传同一尾游标。列齐 `total` 个不同的 `id` 并核对身份，再从该尾补读。增删报 409，即使总数不变也重新取尾列全。放行、结算不改变集合。
2. **续页**：读 `(after, until]`，默认 50 条，最多 100 条。用 `--until` 固定首页上界，按事件游标去重。各读者处理成功才保存页末 `cursor` 和未读完的上界。到达上界才完成本轮。
3. **识别缺口**：最后一条被淘汰事件的游标仍可用。更早、异源、超前或旧分支独有的游标或上界报 410，核对目标后重建现状。连接、授权或读页失败保留原位置。

### Resulting Impacts

- [程序入口](../../plugins/service/docs/requests/batches.md#程序入口)：完整制品用 CLI 或 HTTP。Node 另备 Service 源码，用 `openClient` 的 `batchEventTail`、`list` 和 `batchEvents`。`openRemote` 只透传能力标记。
- [权限](../../plugins/service/docs/operations/instances.md#区分访问身份)：普通用户和管理员可读，受限上报方不可读。`health.batchEvents: 1` 表示支持，不授予读权。
- 旧服务可能忽略 HTTP 的 `at`。缺少能力标记时，Node 的基线查询和续读报 `UNSUPPORTED_BATCH_EVENTS`。改在清理前查单或由提交方另存依据。
- [升级](../../plugins/service/docs/operations/recovery.md#启用批次事件)：准入版本 3 下可读兼容的旧格式 1、2，存量不补事件。新版完整快照用 3，带增量的检查点用 4，旧版拒读。旧进程内宿主的非法提交号须先在原版核对清理。
- [存储](../../plugins/service/state/store.ts)写失败即停发，发布结果不明时保留可能已生效的新代。重开按主文件、交接标记和已提交增量核对。
- 恢复校验窗口连续性和末态。窗内尚存的接管须匹配登记顺序的后缀，同号不能复用窗内已移除的接管身份。窗外历史不作推断。

## Risks / Trade-offs

备份分叉后，窗口内的共同祖先游标仍有效。空页只说明当前恢复分支在该区间没有约定变化，不能排除另一分支已外发。

旧主文件配新代空增量也可能是发布前中断，不能据此判定误回退。回退版本前须排空、核对受理和外发、停写，用原版和升级前的[整组备份](../../plugins/service/docs/operations/recovery.md#保存和恢复)恢复。

两版都有事件前缀且前缀变化时，[快照求差](../../plugins/service/state/snapshot.ts)分段比较，仍引用旧版全局行号。每段至多建一次索引，`Map.set` 次数不超过该段旧行数，合计不超过旧快照行数。
前缀还含可选计划和窗口结构，512 只限制事件行；正文错位仍可能索引历史。

弱引用复用不可变行编码。增量回放后缺少前缀时，首次写入仍可能整窗编码、全表求差。完整快照构造和正文比较仍随状态规模增长。

## Open Questions

无。短窗轮转和旧格式复验支持沿用现有提交路径。
