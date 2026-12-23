# 文档导航

本页供维护 JR 源码仓时使用。授权与交付见 [AGENTS](../AGENTS.md)。使用 JR 或查阅离线说明，从 [README](../README.md) 开始。

## 按改动找入口

| 要核对的行为或任务 | 入口 |
| --- | --- |
| 安装、更新或交付工具 | [安装与更新](installation/start.md) · [构建与发布](distribution/build.md) |
| 声明项目、组合命令或绑定动作 | [项目清单](projects/create.md) · [插件绑定](plugins/binding.md) |
| 追踪一次调用、展开请求或安排同批任务 | [执行路径](execution/overview.md) · [请求语法](execution/requests.md) |
| 在应用中调用动作或连接服务 | [Node 运行库](../packages/runtime/README.md) · [Python 与 Rust 客户端](service/clients.md) |
| 管理实例、接入项目或续查原单 | [服务实例](service/instances.md) · [项目接入](service/attachments.md) · [批次托管](hosting/batches.md) · [按执行控制和重跑](hosting/executions.md) |
| 改变派发顺序、控制额度或恢复托管状态 | [队列与激活](hosting/queue.md) · [共享额度](hosting/limits.md) · [停发与恢复](hosting/recovery.md) |
| 从源码运行 JR、选择检查或复跑 | [开发指南](development/guide.md) |
| 提交 Issue 或 PR、回复使用方、判断能否关闭 | [跨仓贡献指南](development/contributing.md) |
| 修改或审查实现、设计或审查测试 | [编码规范](development/coding-style.md) · [测试策略](testing/strategy.md) |
| 维护 README、示例或随版 Skill | [维护使用说明](development/guides.md) · [Just Run Skill](../skills/just-run/SKILL.md) |

## 工程判断

| 遇到的问题 | 方法与依据 |
| --- | --- |
| JR 为什么这样设计？ | [让拆解和复用成为最顺手的做法](development/philosophy.md) |
| 需求解决什么问题，由哪一层负责？ | [产品与架构判断](../.agents/skills/product-architecture-judgment/SKILL.md) |
| 哪些实现可以删除或复用？ | [最小实现](../.agents/skills/minimal-implementation/SKILL.md) |
| 同一依赖的调用和错误处理应在哪里集中？ | [依赖边界设计](../.agents/skills/dependency-boundary-design/SKILL.md) |
| 多个调用方能共享哪些契约，哪些差异应保留？ | [公约数设计](../.agents/skills/common-denominator-design/SKILL.md) |
| 需要比较测试方案或系统审查一组用例？ | [Test Design](../.agents/skills/test-design/SKILL.md) |
| 哪些工作随规模增长，值得优化吗？ | [性能分析与优化](../.agents/skills/performance-optimization/SKILL.md) · [JR 性能测量](development/performance.md) |
| 文档或 Agent 指令能否让读者正确行动？ | [ai-ready-docs](../.agents/skills/ai-ready-docs/SKILL.md) |

## 计划与决策

| 要查找或维护的内容 | 入口 |
| --- | --- |
| 选择记录位置、判断何时交接 | [项目知识维护](development/knowledge-maintenance.md) · [交付前反查](development/knowledge-maintenance.md#交付前反查) |
| 方案还没定，怎样保存和继续讨论？ | [本地 Issue 草稿规范与模板](development/knowledge-maintenance.md#本地-issue-草稿) · [托管任务控制的讨论](records/issue-drafts/261223-hosted-task-control.md) |
| 查找计划、决策或候选 | [查询命令与运行前置](development/guide.md#查询计划与决策) |
| 维护长期决策 | [Decision Records](../.agents/skills/decision-records/SKILL.md) · [正式决策索引](records/decisions/decision-index.json) |
| 规划、验收或结项 | [Change Plan](../.agents/skills/change-plan/SKILL.md) · [计划目录](../changes) |
| 现成工作流能替 JR 管理哪些任务操作？ | [跨提交控制、共享工作与批量改边的方案对照](records/investigations/261223-survey-task-control-models.md) |
| 批量调整约束，何时重算比逐边更新更快？ | [矩阵表示、增量与共同结构的实验](records/investigations/261223-compare-constraint-matrix-updates.md) |
| 关系本身也会变，哪些现成方法支持整块修改、局部例外和双向查询？ | [动态二元关系的论文与实现对照](records/investigations/261223-survey-dynamic-binary-relations.md) |
| 共享约束只改一项，为什么有时要重查整条队列？ | [局部例外、预计算与内核准入实验](records/investigations/261223-study-dynamic-relation-costs.md) |
| 为什么把开发试验和回归保护分开判断？ | [调查回顾：从测试账本、Test Design 到 JR 工作流](records/investigations/261223-separate-development-feedback-from-regression-tests.md) · [试点结论：验证后留下什么？](records/issue-drafts/261223-development-feedback.md) |
| JR 插件系统要接入 Cordis 还是只参考？ | [选型建议与 DSH 定制](records/investigations/261223-trace-cordis-and-dsh-lifecycles.md) · [两版核心与 JR 协作实测](records/investigations/261223-evaluate-cordis-for-jr.md) |
| 历史调查 | [调度中心选型](records/investigations/261213-simplify-generate-service.md) · [常驻应用与触发实验](records/investigations/261218-embed-runtime-and-triggers.md) |
