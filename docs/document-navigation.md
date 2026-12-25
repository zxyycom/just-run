# 文档导航

本页供维护 JR 源码仓时使用。授权与交付见 [AGENTS](../AGENTS.md)。使用 JR 或查阅离线说明，从 [README](../README.md) 开始。

## 按改动找入口

| 要核对的行为或任务 | 入口 |
| --- | --- |
| 安装、更新或交付工具 | [安装与更新](installation/start.md) · [构建与发布](distribution/build.md) · [目录安装与升级](installation/directory.md) |
| 在请求中构建、接入和查询插件 | [绑定随版工具](../plugins/README.md#组合随版工具动作) · [选择构建目标](distribution/build.md#在请求中选择构建目标) · [组合管理动作](installation/start.md#在请求中组合管理动作) |
| 声明项目、组合命令或绑定动作 | [项目清单](projects/create.md) · [插件绑定](plugins/binding.md) |
| 填写和管理插件设置 | [填写与查询](../plugins/settings/README.md) · [用 JR 请求生成默认值](../plugins/settings/requests.md) · [授权凭据与回调](../plugins/settings/providers.md) |
| 为插件接入设置 | [声明字段](../plugins/settings/README.md#声明插件设置) · [从 Node 调用](../plugins/settings/README.md#从-node-调用) · [验证设置](testing/projects.md#核对插件设置) |
| 在私有 R2 分享或凭回执取回文件，调整部署限额 | [Object Store 命令](../plugins/object-store/README.md) · [配置与限额](../plugins/object-store/README.md#选择存储配置) · [Node 与 JR 接入](../plugins/object-store/integration.md) · [对象存储联验](testing/integrations.md#私有-r2-对象存储) |
| 追踪一次调用、展开请求或安排同批任务 | [执行路径](execution/overview.md) · [请求语法](execution/requests.md) |
| 在应用中调用动作或连接服务 | [Node 运行库](../packages/runtime/README.md) · [Python 与 Rust 客户端](service/clients.md) |
| 管理实例或接入项目 | [服务实例](service/instances.md) · [项目接入](service/attachments.md) · [服务管理](hosting/management.md) |
| 提交、续查、暂停或重跑 | [按批次或单项](hosting/batches.md) · [按执行号选择，可跨提交](hosting/executions.md) |
| 改变派发顺序、控制额度或恢复托管状态 | [队列与激活](hosting/queue.md) · [共享额度](hosting/limits.md) · [停发与恢复](hosting/recovery.md) |
| 从源码运行 JR、选择检查或复跑 | [开发指南](development/guide.md) |
| 核对项目版本或交付附件 | [版本联动](distribution/versions.md) · [本地发行源和附件校验](distribution/build.md#准备本地发行源和附件) |
| 准备 JR 候选或正式发行 | [本机复验与云端发行](development/releasing.md) · [0.3.0 发行说明](releases/0.3.0.md) |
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
| 方案还没定，怎样保存和继续讨论？ | [本地 Issue 草稿规范与模板](development/knowledge-maintenance.md#本地-issue-草稿) · [托管任务控制](records/issue-drafts/261223-hosted-task-control.md) · [一次调度变更影响谁](records/issue-drafts/261223-scheduling-impacts.md) |
| 为什么区分命令结果和动作结果？ | [管理动作的失败传播](records/issue-drafts/261224-compose-management-actions.md) |
| 项目怎样定版和发布？ | [版本与发行讨论](records/issue-drafts/261225-prepare-project-releases.md) · [通用构建能力](records/decisions/261225-reuse-versioning-and-release-actions.md) · [版本联动](records/decisions/261225-resolve-linked-versions-for-release.md) · [安装包兼容范围](records/decisions/261225-derive-installation-targets-from-artifacts.md) · [JR 云端发布](records/decisions/261225-publish-jr-from-a-cloud-workflow.md) |
| 运行时可选的插件，交付时是否需要带上？ | [延后缺包诊断](records/decisions/261224-defer-absent-optional-callbacks.md) · [构建时选择](records/decisions/261224-select-optional-bindings-at-build-time.md) · [讨论过程](records/issue-drafts/261224-optional-plugin-bindings.md) |
| 为什么选择按需取值和独立授权？ | [取值时机与回调讨论](records/issue-drafts/261225-settings-requests.md) · [复用全局项目](records/decisions/261225-produce-settings-with-global-jr-requests.md) · [按消费方授权](records/decisions/261225-authorize-default-callbacks-by-consumer.md) |
| Settings 与对象存储议题怎样收束？ | [用户设置与受信取值](records/issue-drafts/261224-plugin-settings.md) · [链接有效期](records/issue-drafts/261224-object-link-ttl.md) · [按回执取回原件](records/issue-drafts/261224-object-retrieval.md) · [Change 分工](records/issue-drafts/261224-plugin-settings.md#change-分工) |
| 查找计划、决策或候选 | [查询命令与运行前置](development/guide.md#查询计划与决策) |
| 维护长期决策 | [Decision Records](../.agents/skills/decision-records/SKILL.md) · [正式决策索引](records/decisions/decision-index.json) |
| 规划、验收或结项 | [Change Plan](../.agents/skills/change-plan/SKILL.md) · [计划目录](../changes) |
| 为什么把开发试验和回归保护分开判断？ | [调查回顾：从测试账本、Test Design 到 JR 工作流](records/investigations/261223-separate-development-feedback-from-regression-tests.md) · [试点结论：验证后留下什么？](records/issue-drafts/261223-development-feedback.md) |
| JR 插件系统要接入 Cordis 还是只参考？ | [选型建议与 DSH 定制](records/investigations/261223-trace-cordis-and-dsh-lifecycles.md) · [两版核心与 JR 协作实测](records/investigations/261223-evaluate-cordis-for-jr.md) |
| 历史调查 | [调度中心选型](records/investigations/261213-simplify-generate-service.md) · [常驻应用与触发实验](records/investigations/261218-embed-runtime-and-triggers.md) |

### 托管执行控制的调查参考

以下调查按当时的版本和实验条件阅读。当前用法见[执行控制](hosting/executions.md)和[队列管理](hosting/queue.md)，采用依据见[按执行选择、按位置限制共享工作](records/decisions/261223-control-executions-by-position.md)。

- **方案选型**：[现成工作流能处理哪些操作](records/investigations/261223-survey-task-control-models.md) · [动态关系如何支持整块修改、局部例外和双向查询](records/investigations/261223-survey-dynamic-binary-relations.md)
- **成本对照**：[矩阵重算与逐边更新](records/investigations/261223-compare-constraint-matrix-updates.md) · [局部修改为何可能重查整队](records/investigations/261223-study-dynamic-relation-costs.md)
