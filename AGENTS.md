# Just Run 开发约定

维护 JR 时从[文档导航](docs/document-navigation.md)查找公开契约和工程规范。使用 JR 从 [README](README.md) 开始。

## 修改与授权

修改前核对 Git 根、分支、暂存区和未提交工作，保留他人改动。提交前检查本地 hook，只提交获准的内容。推送、发布、覆盖安装、修改真实服务或凭据，须取得针对目标的授权。

## 文档与示例

维护文档、示例或 Agent 指令时用 [ai-ready-docs](.agents/skills/ai-ready-docs/SKILL.md) 审阅。根目录的 Markdown 只留 README 和 AGENTS，`docs/` 直属只留文档导航。

先按[正文归属](docs/development/documentation.md#选择正文位置)确定谁定义行为，再从读者的任务入口链接。插件用法随插件维护；JR 自身的组合、共同约定、工程规范和记录放在 `docs/`。

## 实现原则

- 先确认调用方需要的结果，再决定是否新增实现。优先考虑删除、复用或就地修改，按已有需求提取抽象。
- 按[编码规范](docs/development/coding-style.md)把判断交给掌握必要信息的组件。让关键行为便于单独运行和观察，设计时核对[工作量与性能](docs/development/performance.md#核对工作量与性能)。

## 测试与验证

- 开发时可写临时测试，优先用能暴露目标错误的低成本方式验证。
- 从需求和调用方依赖的契约确定预期。考虑哪种错误实现也能通过，再选能区分对错的输入和观察点。
- 验证后，按错误发生的可能性和影响决定是否长期保留测试。架构调整时复核相关路径和兼容要求，移除已失去保护价值的检查。

仓库脚本用 `bun run <脚本名>`。日常用 `bun run gate` 按变更选测，按[测试策略](docs/testing/strategy.md#选择检查)核对实际范围并补验遗漏的领域。

测试方法见[测试策略](docs/testing/strategy.md)；安装、服务与恢复验证遵守[隔离与证据](docs/testing/strategy.md#隔离与证据)。

要验证使用者能否自行找到入口并完成任务时，做一次[角色试用](docs/testing/strategy.md#角色试用)。把解法和验收依据留给观察者。

## 项目知识维护

- 讨论、设计、评审或实施涉及长期取舍时，先用 [Decision Records](.agents/skills/decision-records/SKILL.md) 查阅相关决策和候选。决定形成或改变时，在任务范围内自主维护记录。
- 交付前按[项目知识维护](docs/records/README.md)核对讨论结论和实际改动，补齐遗漏。实施 Change 时，在勾选相应任务前完成交接。

## 交付

交付时说明改动、实际执行的命令和平台、观察结果及未覆盖范围，区分源码、制品与部署状态。调度内核由独立仓库维护，内核改动与 JR 子模块指针更新分别验收。
