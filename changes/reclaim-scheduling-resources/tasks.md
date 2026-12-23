# Tasks

从最小输入复核残留，逐层验收。

## Readiness

- [x] 0.1 核对 JR c2a2400、内核 85257ff 和现行契约。隔离宿主每轮清理关闭重开，四个新提交号留下 1、2、3、4 个局部池；同号始终 1 个，纯共享为 0。

## Implementation

- [x] 1.1 内核 `6f8563c` 原子清任务及指定池。独立审查从实例、分支、快照及重放对照 960 组，64 组成功，896 组拒绝且状态不变。
- [x] 1.2 JR `b991c33` 按策略寿命清理；旧版真实完整状态、关闭前增量均能接回，保留共享占用和在册池，同名可换上限。
- [x] 1.3 JR `20102f2` 解除对完整恢复快照的引用。核查关系及索引，区分退役编号、存量凭据和无效持有。
- [x] 1.4 JR `3e5677e` 解除长工作对已取消借用者的持有。核对最后退出、关停、失败与结果交付，见设计中的竞态差异。

## Verification

- [x] 2.1 正确性独立审核无阻断；按编码规范复核生产实现。Test Design 补强组外引用、清理实效与恢复修订；ai-ready-docs 优化升级、清理和工作流入口。两仓决策与文档链接通过检查。
- [x] 2.2 JR 子模块指向 `6f8563c`。探针保存在 `96aca2f`，复跑步骤与局限见[调查报告](../../docs/records/investigations/261223-check-scheduling-lifetimes.md)。

Linux x86-64，Node 24.18.0、26.8.2 分别通过：

```bash
(cd vendor/scheduler-core && node --test workflows/*.ts) # 36 项
node --test tests/execution/{local,schema-inputs}.test.ts tests/hosting/{host,persistence,resume,host-triggers}.test.ts \
  tests/scheduling/{scheduled,recover,recover-stop,quota-usage,resource-policy,external-lease,store}.test.ts tests/relations/*.test.ts # 154 项
bun run gate --all # 11/11
```

另做内核源码与工作流严格类型检查、`bun run docs` 和两仓决策检查。未覆盖真实服务、发行制品、其他平台或线上内存峰值。
