# 文档导航

安装和日常使用从 [README](../README.md) 开始。维护时先找要改的行为，再看[如何验证](testing/strategy.md#维护与复跑)。已知插件名可直接从它的 README 进入。

## 按改动找入口

### JR 怎样组合这些能力？

- **使用已有工具**：[启动和接入工具](composition/tools.md) → [复用命令](composition/commands.md)。
- **让别人调用自己的实现**：[公开动作和命令](composition/exports.md) → [查清单的字段约定](composition/manifest.md)。
- **追踪执行结果**：[一次调用如何执行](composition/invocation.md)，从选中入口跟到本地结果或托管回执。

### 哪个插件决定具体行为？

从[插件索引](../plugins/README.md)选择当前步骤，对照 JR 用法和独立调用入口：

- 写了命令或动作但结果不对？先看[命令签名与请求展开](../plugins/README.md#编写命令和请求)，再查[输入、预览与调度](../plugins/README.md#在本地执行)。
- 想把调用交给后台？从[连接与托管](../plugins/README.md#连接和管理服务)选择应用接口、服务端或客户端。
- 想把工具交给别人？区分使用方的[接入和配置](../plugins/README.md#接入和配置工具)与作者的[构建和交付](../plugins/README.md#构建和交付)。

## 维护 JR 本身

- **理解架构**：[设计思路](architecture/principles.md) → [入口依赖图](architecture/dependencies.md) → [根清单如何装配](architecture/assembly.md)。
- **实现与验证**：[准备源码环境](development/setup.md) · [编码规范](development/coding-style.md) · [选测和复跑](testing/strategy.md)。
- **交付版本**：[构建与首装](development/build.md) · [本机试用](development/local-trial.md) · [正式发行](development/releasing.md) · [迁移已有调用方](releases/upgrade.md)。

## 工程判断

遵守[开发约定](../AGENTS.md)。涉及长期取舍时先查[已有决策](#计划与决策)。

| 遇到的问题 | 方法与依据 |
| --- | --- |
| 需求解决什么问题，谁负责？ | [产品与架构判断](../.agents/skills/product-architecture-judgment/SKILL.md) |
| 哪些实现能省去？哪些责任应集中？ | [最小实现](../.agents/skills/minimal-implementation/SKILL.md) · [依赖边界](../.agents/skills/dependency-boundary-design/SKILL.md) · [公约数设计](../.agents/skills/common-denominator-design/SKILL.md) |
| 哪些工作随规模增长，值得优化吗？ | [性能分析与优化](../.agents/skills/performance-optimization/SKILL.md) · [JR 性能测量](development/performance.md) |
| 什么能证明行为正确，哪些测试值得保留？ | [测试策略](testing/strategy.md) · [Test Design](../.agents/skills/test-design/SKILL.md) |
| 说明、示例和随版 Skill 放在哪里、如何验收？ | [维护使用说明](development/documentation.md) · [AI-Ready Docs](../.agents/skills/ai-ready-docs/SKILL.md) · [Just Run Skill](../skills/just-run/SKILL.md) |
| 如何提交或处理 Issue 和 PR？ | [跨仓贡献指南](development/contributing.md) |

## 计划与决策

按[项目知识维护](records/README.md)选择草稿、调查、决策或实施计划。可[按主题追溯讨论](records/README.md#按主题追溯讨论)，也可[用命令查询记录](records/README.md#查询计划与决策)。
