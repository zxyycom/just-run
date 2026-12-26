# 文档导航

维护 JR 时，从下表找到行为说明，再按[开发指南](development/guide.md#维护与复跑)选择验证入口。只想安装 JR 或使用插件，从 [README](../README.md) 开始。

[从源码运行](development/guide.md#从本仓运行) · [选择检查](development/guide.md#选择检查) · [工程判断](#工程判断) · [计划与决策](#计划与决策)

## 按改动找入口

### 项目、命令与动作

| 要核对什么 | 行为说明 | 怎样验证 |
| --- | --- | --- |
| 项目如何公开入口、命令怎样解析参数 | [清单](projects/create.md) · [命令树](projects/commands.md) · [CLI 签名](../plugins/cli/README.md#签名与选项) · [文件和原始参数](../plugins/cli/inputs.md) | [从清单到调用](testing/projects.md#从清单到调用) |
| 请求如何选择、组合和执行动作 | [执行路径](execution/overview.md) · [请求语法](execution/requests.md) · [动作绑定](plugins/binding.md) · [从 Node 调用本地动作](../plugins/actions/README.md) | [公开声明和示例](testing/projects.md#核对公开声明和示例) |
| 插件如何取得设置和凭据 | [配置](../plugins/settings/README.md) · [字段声明与 Node 调用](../plugins/settings/development.md) · [按需取值](../plugins/settings/requests.md) · [授权](../plugins/settings/providers.md) | [插件设置](testing/projects.md#核对插件设置) |
| 如何嵌入应用或连接服务 | [Node 运行库](../plugins/runtime/README.md) · [实例](../plugins/runtime/lifecycle.md) · [数据](../plugins/runtime/data.md) · [Python 和 Rust 客户端](service/clients.md) | [Node 包](testing/runtime.md) · [服务客户端](testing/service.md#cli-与客户端) |
| 可选插件需要哪些依赖 | [插件目录](../plugins/README.md#可选项目) · [按需准备开发环境](development/guide.md#维护独立插件) | [外部工具和可选项目](testing/integrations.md) |

### 安装与交付

| 要核对什么 | 行为说明 | 怎样验证 |
| --- | --- | --- |
| 接入、查询或更新依赖 | [安装项目](installation/start.md#安装项目) · [查询公开入口](plugins/query.md) · [管理动作](installation/start.md#在请求中组合管理动作) | [从安装到查询](testing/projects.md#从安装到查询) |
| 制作命令、插件包或本地发行源 | [选择制品](distribution/build.md) · [版本联动](distribution/versions.md) · [绑定构建动作](../plugins/README.md#组合随版工具动作) | [构建与首装](development/build.md) |
| 将 JR 或应用交付到指定目录 | [目录安装与升级](installation/directory.md) | [安装专项](testing/projects.md#从安装到查询) |
| 准备 JR 正式版本 | [本机复验与云端发行](development/releasing.md) · [0.3.0 发行说明](releases/0.3.0.md) | [验收候选](development/releasing.md#本机复验候选) |

### 服务与调度

- **部署**：[实例](service/instances.md)管连接和进程，[接入](service/attachments.md)管授权和订阅。检查与变更见[服务管理](hosting/management.md)。
- **任务**：[用动作提交](hosting/batch-actions.md)，按提交号[查询批次或单项](hosting/batches.md)，按执行引用[跨提交选择、暂停和重跑](hosting/executions.md)。同批内的前置关系见[调度](execution/scheduling.md)。
- **运行状态**：[队列与激活](hosting/queue.md) · [共享额度](hosting/limits.md) · [触发规则](hosting/events.md) · [停发与恢复](hosting/recovery.md)。
- **验证**：[调度内核与 JR](testing/scheduling.md) · [托管服务](testing/service.md)。

## 工程判断

先读[开发约定](../AGENTS.md)和[编码规范](development/coding-style.md)。涉及产品方向时，先看[设计思路](development/philosophy.md)，再查[已有决策](#计划与决策)。

| 遇到的问题 | 方法与依据 |
| --- | --- |
| 需求解决什么问题，谁负责？ | [产品与架构判断](../.agents/skills/product-architecture-judgment/SKILL.md) |
| 哪些实现能省去？哪些责任应集中？ | [最小实现](../.agents/skills/minimal-implementation/SKILL.md) · [依赖边界](../.agents/skills/dependency-boundary-design/SKILL.md) · [公约数设计](../.agents/skills/common-denominator-design/SKILL.md) |
| 哪些工作随规模增长，值得优化吗？ | [性能分析与优化](../.agents/skills/performance-optimization/SKILL.md) · [JR 性能测量](development/performance.md) |
| 什么能证明行为正确，哪些测试值得保留？ | [测试策略](testing/strategy.md) · [Test Design](../.agents/skills/test-design/SKILL.md) |
| 说明、示例和随版 Skill 放在哪里、如何验收？ | [维护使用说明](development/guides.md) · [AI-Ready Docs](../.agents/skills/ai-ready-docs/SKILL.md) · [Just Run Skill](../skills/just-run/SKILL.md) |
| 如何提交或处理 Issue 和 PR？ | [跨仓贡献指南](development/contributing.md) |

## 计划与决策

按[项目知识维护](development/knowledge-maintenance.md)选择记录位置。已有记录可用[查询命令](development/guide.md#查询计划与决策)查找。

- **待讨论的问题**：用[本地 Issue 草稿](development/knowledge-maintenance.md#本地-issue-草稿)记录问题和取舍。
- **已采用的方向**：按 [Decision Records](../.agents/skills/decision-records/SKILL.md) 查阅和维护[正式决策](records/decisions/decision-index.json)。
- **实施和验收**：按 [Change Plan](../.agents/skills/change-plan/SKILL.md) 维护[实施计划](../changes)，交付前[核对知识交接](development/knowledge-maintenance.md#交付前反查)。

### 按主题追溯讨论

以下材料记录当时的问题、证据和取舍。核对当前行为时，回到[对应领域](#按改动找入口)。

- **插件组合**：[目标依赖图](development/composition.md) · [谁给函数加上命令或动作](records/issue-drafts/261226-compose-without-project-model.md) · [目录外依赖与仓库目录职责](records/investigations/261225-review-project-boundaries.md)。
- **设置与插件**：[共享设置和对象存储](records/issue-drafts/261224-plugin-settings.md) · [默认值与回调](records/issue-drafts/261225-settings-requests.md) · [可选插件](records/issue-drafts/261224-optional-plugin-bindings.md)。
- **构建和管理**：[版本与发行](records/issue-drafts/261225-prepare-project-releases.md) · [管理动作与失败传播](records/issue-drafts/261224-compose-management-actions.md)。
- **调度与托管**：[任务控制](records/issue-drafts/261223-hosted-task-control.md) · [调度变更的影响](records/issue-drafts/261223-scheduling-impacts.md) · [调度中心选型](records/investigations/261213-simplify-generate-service.md) · [常驻应用与触发实验](records/investigations/261218-embed-runtime-and-triggers.md)。
- **工程方法**：[开发反馈与回归保护](records/issue-drafts/261223-development-feedback.md) · [Cordis 选型与 DSH 定制](records/investigations/261223-trace-cordis-and-dsh-lifecycles.md) · [两版核心对照](records/investigations/261223-evaluate-cordis-for-jr.md)。
