# Just Run 开发约定

维护 JR 从[文档导航](docs/document-navigation.md)按任务查找公开契约和工程规范。使用 JR 从 [README](README.md) 开始。

## 修改与授权

- 修改前核对 Git 根、分支、暂存区和未提交工作，保留他人改动。提交前检查本地 hook，只提交获准的内容。推送、发布、覆盖安装、修改真实服务或凭据，须取得针对目标的授权。
- 修改或审查代码先确认调用方依赖的行为，按[编码规范](docs/development/coding-style.md)判断实现归属，设计时核对[工作量与性能](docs/development/guide.md#核对工作量与性能)。设计或审查测试按[测试策略](docs/testing/strategy.md)选用 Test Design。
- 维护文档、示例或 Agent 指令用 [ai-ready-docs](.agents/skills/ai-ready-docs/SKILL.md) 审阅。根目录的 Markdown 只留 README 和 AGENTS，`docs/` 直属只留文档导航，其余文档按[正文归属](docs/development/guides.md#选择正文位置)放入对应领域。

## 项目知识维护

- 讨论、设计、评审或实施涉及长期取舍时，先用 [Decision Records](.agents/skills/decision-records/SKILL.md) 查阅相关决策和候选。决定形成或改变时，在任务范围内自主维护记录。
- 交付前按[项目知识维护](docs/development/knowledge-maintenance.md)核对讨论结论和实际改动，补齐遗漏。实施 Change 时，在勾选相应任务前完成交接。

## 验证与交付

仓库脚本用 `bun run <脚本名>`，按[开发指南](docs/development/guide.md#选择检查)选择能验证本次行为的最小检查。安装、服务与恢复验证遵守[隔离与证据](docs/testing/strategy.md#隔离与证据)。调度内核由独立仓库维护，内核改动与 JR 子模块指针更新分别验收。

交付时说明改动、实际执行的命令和平台、观察结果及未覆盖范围，区分源码、制品与部署状态。
