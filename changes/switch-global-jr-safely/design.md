# Design

`jr-admin` 比较两次离线选版的结果；用户确认后，`switch` 和 `rollback` 都只发布一个新的默认引用。

## Context

[#21](../../docs/records/decisions/261230-select-trusted-jr-before-launch.md) 已提供稳定的 `jr`、`global-jr` 和独立管理入口。安装身份区分同版异源；`catalog.json` 决定可选集合，`default.json` 指定其中一个身份。Home 与工作目录分别决定全局环境和项目上下文。

[交错实验](../../docs/records/investigations/261230-managed-switch-isolation.md)中，发行直链已经执行新版，全局绑定仍返回旧版。旧宿主、直链和外部写入不一定遵守参与者的锁与标记。按[新决策](../../docs/records/decisions/261230-switch-only-default-jr.md)，换默认无需改这些资源，原计划的跨范围隔离、联合换绑、旧链接迁移、服务协调和多项恢复退出范围。

## Goals / Non-Goals

让用户在切换前看清影响，切换后能查证并退回前值。保留 Home、插件、链接和服务的独立生命周期，不提供整套环境快照、切换或迁移。

## Decisions

### Intended Change

1. **只读预览。** [管理入口](../../plugins/launcher/managed/plan.ts)复用[离线选择](../../plugins/launcher/managed/select.ts)，在同一轮[快照](../../plugins/launcher/managed/snapshot.ts)中比较指定项目与 Home 的前后状态。列出宿主身份、入口、提供方及兼容性、链接去向、冲突、未知、未评估项和 `writes`。不建目录、取写锁、联网、调用 pnpm、执行插件或探活服务。输入在读取中变化即丢弃结果。
2. **确认与发布。** 预览凭据 `token` 绑定操作、目标、检查范围、集合与默认引用的修订、报告和输入证据。取消或同一身份无差异时不取写锁。有变化时与 `add` 共用[部署互斥](../../plugins/launcher/managed/store.ts)，锁内重做预览并校验凭据；锁冲突、目标不可用或重验不符均不发布。
3. **切换与回退。** `switch` 仅接受已加入的身份；`rollback` 只取当前引用的 `previous`，须重新预览和确认。两者在部署目录内原子替换 `default.json`，写入目标 `id`、刚换下的 `previous` 和新 `revision`，随后回读核实。中断后从绝对路径运行 `jr-admin status`，对照身份、前值、修订及错误判断是否生效，不重放旧确认。

### Resulting Impacts

- **加入独立生效。** `--jr-try` 只影响本次调用。普通 `add` 只发布集合，可能立即改变无锁范围项目并使旧切换凭据失效。首次 `add --initial` 先写默认引用再发布集合。若只留下含 `id`、`revision` 的初始引用，普通分派拒绝启动；仅同一候选重新预览确认后可补发集合，原引用不变。
- **跟随取决于入口。** 无直接宿主要求的项目仍执行项目命令。受管 `global-jr` 跳过项目选版；[显式跟随的短命令](../../plugins/install/docs/commands.md#让短命令跟随默认版)经该入口换宿主，固定链接和发行直链仍指向原件。[共享服务](../../docs/records/decisions/261219-anchor-shared-host-at-global-installation.md)仍从全局安装确定宿主。
- **删除实验机制。** 从分派、预览、存储和核查路径移除 `.jr-switch-pending`、`.jr-switch-revision` 屏障，删除跨范围锁、事务日志与恢复实现、专用导出及实验测试。移除 `status` 的 `pending`、`transaction` 字段，保留集合和默认引用自身的修订、安装核验与错误诊断。清理代码不授权删除用户现场文件。

## Risks / Trade-offs

预览是静态判断，不能证明动态调用兼容或服务在线。部署锁只协调受管发布，不能冻结外部编辑。保留旧安装便于在途调用和回退；回退无法撤销另行加入、换绑、重建链接或服务操作。

## Open Questions

无。按[任务清单](tasks.md#verification)复验收缩后的边界。
