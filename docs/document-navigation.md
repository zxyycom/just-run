# 文档导航

维护 JR，从改动涉及的行为进入。进入插件后按该插件的说明选用法和专题。安装和日常使用从 [README](../README.md) 开始。

## 按改动找入口

| 要解决的问题 | 从哪里开始 |
| --- | --- |
| JR 如何选用各项能力？ | [入口依赖图](development/composition.md) · [根清单与命令装配](development/root-manifest.md) |
| 怎么声明和调用？ | [用清单公开入口](projects/create.md) · [一次调用如何执行](execution/overview.md) |
| 怎么接入已有工具？ | [安装与更新](installation/start.md) · [按用途选工具](../plugins/README.md) |
| 怎么开发动作或命令？ | [动作绑定](../plugins/actions/binding.md) · [命令树](../plugins/cli/README.md) · [设置](../plugins/settings/README.md) |
| 怎么在应用或服务中运行？ | [Node 运行库](../plugins/runtime/README.md) · [托管服务与客户端](../plugins/service/README.md) |
| 怎么交付自己的工具？ | [构建和制包](../plugins/distribution/README.md) · [离线安装](../plugins/delivery/README.md) |
| 怎么维护和验证 JR？ | [源码环境](development/setup.md) · [选择检查](testing/strategy.md#选择检查) · [构建与首装](development/build.md) · [正式发行](development/releasing.md) |

## 工程判断

先读[开发约定](../AGENTS.md)和[编码规范](development/coding-style.md)。涉及产品方向时，先看[设计思路](development/philosophy.md)，再查[已有决策](#计划与决策)。

| 遇到的问题 | 方法与依据 |
| --- | --- |
| 需求解决什么问题，谁负责？ | [产品与架构判断](../.agents/skills/product-architecture-judgment/SKILL.md) |
| 哪些实现能省去？哪些责任应集中？ | [最小实现](../.agents/skills/minimal-implementation/SKILL.md) · [依赖边界](../.agents/skills/dependency-boundary-design/SKILL.md) · [公约数设计](../.agents/skills/common-denominator-design/SKILL.md) |
| 哪些工作随规模增长，值得优化吗？ | [性能分析与优化](../.agents/skills/performance-optimization/SKILL.md) · [JR 性能测量](development/performance.md) |
| 什么能证明行为正确，哪些测试值得保留？ | [测试策略](testing/strategy.md) · [Test Design](../.agents/skills/test-design/SKILL.md) |
| 说明、示例和随版 Skill 放在哪里、如何验收？ | [维护使用说明](development/documentation.md) · [AI-Ready Docs](../.agents/skills/ai-ready-docs/SKILL.md) · [Just Run Skill](../skills/just-run/SKILL.md) |
| 如何提交或处理 Issue 和 PR？ | [跨仓贡献指南](development/contributing.md) |

## 计划与决策

按[项目知识维护](development/knowledge-maintenance.md)选择草稿、调查、决策或实施计划。可[按主题追溯讨论](development/knowledge-maintenance.md#按主题追溯讨论)，也可[用命令查询记录](development/knowledge-maintenance.md#查询计划与决策)。
