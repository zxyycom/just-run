# Design

先以真实消费路径验证契约，再逐个移除重复装配。

## Context

[Generate 命令](../../plugins/generate/cli.ts)有独立的调度器装配；[动作](../../plugins/generate/action.ts)和[执行流程](../../plugins/generate/generate.ts)中存在必须取得额度却循环尝试的路径。外部项目的媒体检查和工具组合可用脱敏样例重现。

## Goals / Non-Goals

交付 JR 仓内插件迁移和离线消费验收。父仓及其他仓库仅提供使用场景；真实媒体生成、外部发布和部署切换不在本项范围。

## Decisions

### Intended Change

1. 用无网络、无付费的消费样例验证 `unify-execution-entrypoints` 的公开入口。两个 CLI 将共享工作交给同一宿主，复用现有提交协议；普通本地工作沿用进程内环境。
2. 按[排队优先的资源规则](../../docs/records/decisions/261219-prioritize-queued-resource-requests.md)，将必须等待的动态申请改为 `requestUsage`，传递原任务、撤销与释放责任。保留原单核对、发送前授权和停发条件。只有允许失败的即时尝试继续使用 `setUsage`。
3. 媒体命令按需采用输入交接和原生进程复用能力。独立 CLI 对照本地执行、服务托管及安装后的命令描述。验证命令退出只结束本方等待，其他调用仍可复用宿主。

### Resulting Impacts

每个入口保留原命令、输出和错误语义。外部消费方可依据离线样例迁移；验收记录列明已迁移的 JR 插件与只做模拟的外部用例。

## Risks / Trade-offs

相同输入不一定代表同一业务请求。在途合并只覆盖明确共享的并发工作，成功缓存按业务策略管理，已受理任务按原编号恢复。分开核对三种寿命，避免重复提交。

### 验收证据

`consumer.ts`、`generate-queue.ts`、`generate-project.ts`、`generate.ts`、`faults.ts` 覆盖双命令竞争、超限、撤销、排队撤权、原单接续、失败停发和在途回执收尾；真实外发为零。独立 CLI 帮助创建 0 个 Runtime，业务每次 1 个；命令侧均无新增调度器或子进程。闲退后查回原单且执行业务一次。

## Open Questions

已确认：Generate 使用统一批次入口并排队申请必需额度。媒体命令保留单次入口，连续调用由装配方选择共享范围。
