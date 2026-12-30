# Tasks

从基线逐组审到最终代码，按[实测与独立验收](design.md#implementation-observations)确认结果并完成知识交接。

## Readiness

- [x] 0.1 核对了 `6953d83` 九域 127 个文件、918 个执行节点及 `projects` 原 32 份分组，分开记录静态注册、展开节点、计时与进程计数。
- [x] 0.2 删除前只读追踪了运行、构建、类型与测试依赖，确认 CLI 不消费 `@just-run/native-process`，区分了主线准备、点名恢复和独立制品要求。

## Implementation

- [x] 1.1 审完设置组 9 份，分开验证逐次读取与业务批次复用，保留歧义拒写、预检不执行和取值失败传播。
- [x] 1.2 审完开发工具组 5 份，撤掉重复准备，保留全选兜底、点名失败诊断和双锁原文保护。
- [x] 1.3 审完命令与模型组 18 份，核对显式导出、分派、声明与加载、来源和制品差异，原 32 份均有裁决。
- [x] 1.4 审完其余八域 95 份，按[分域取舍](design.md#intended-change)核对保留位置及退出损失，无未审或未决项。
- [x] 1.5 清理了 CLI 的原生包开发链接、可选 peer、元数据及同包锁项。隔离冻结、仓外调用与原生错误对照通过，主线开发清单未变。
- [x] 1.6 清掉失用夹具与重复准备，核对了其他消费者及复跑链接。按[开发约定](../../AGENTS.md)和[编码规范](../../docs/development/coding-style.md)复查了改动及临时代码，[AI-Ready Docs](../../.agents/skills/ai-ready-docs/SKILL.md)审阅通过。

## Verification

- [x] 2.1 未参与实施的子代理按 [Test Design](../../.agents/skills/test-design/SKILL.md) 复核最终差异与跨域承接。错写、重复续查、发行隔离和失败传播四组反例均检出，恢复后通过。
- [x] 2.2 118 份改动测试逐件复跑及相邻检查通过。首败已修复，`bun run gate` 自动选齐九域，与 `bun run gate --all` 均通过，无跳过或现场残留。
- [x] 2.3 同口径对账了代码、场景、启动、准备与清理、逐域及整轮时间，确认维护量和实际工作减少，标明了计数与样本限制。
- [x] 2.4 对照讨论、变更历史和工作区核对了文档归属、决策与候选。交接了平台、版本、命令及源码和制品证据边界；`bun run decision check` 和 `bun run change check changes/trim-jr-regression-work` 通过。
