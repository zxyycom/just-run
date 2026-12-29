# 项目知识维护

按下一位维护者要回答的问题选择记录位置。同一项取舍只在一处写全理由，其他材料按需引用。

## 按用途选择位置

| 要回答的问题 | 依据 |
| --- | --- |
| 现在怎么用，谁负责？ | [领域文档](../development/documentation.md#选择正文位置)说明当前契约；插件用法随插件维护 |
| 实际实现、验证和交付了什么？ | 代码、测试结果、制品和验收证据 |
| 还在讨论什么，为什么换了思路，下次从哪里继续？ | [本地 Issue 草稿](#本地-issue-草稿)保留问题、关键转折和未决项 |
| 为什么选这个方向，哪些条件改变后值得重议？ | [决策记录](decisions/decision-index.json)保留长期理由和适用边界 |
| 当时查到了什么，结论适用于哪些条件？ | [调查报告](investigations)保留值得独立复核的证据和局限 |
| 这次要做什么，进展如何？ | [实施计划](../../changes)记录分步交付；需要跨会话交接实施计划时用 [Change Plan](../../.agents/skills/change-plan/SKILL.md) |

例如，“这次让 B 先尝试”是一次操作。[队列管理](../../plugins/service/docs/operations/queue.md#调整申请顺序)说明怎么移动申请；[托管准入决策](decisions/261222-use-core-queue-for-hosted-admission.md)解释为什么“让 B 先尝试”和“让 A 等 B 结束”要分开表达。

## 查询计划与决策

- **实施计划**：用 `bun run change list` 查看当前计划。首次使用先用 `bun run setup:change` 恢复依赖。
- **长期取舍**：用主题词搜索活动决策，例如 `bun run decision search 拓扑队列`。候选另用 `bun run decision candidates` 查看。首次使用按 [Decision Records 的运行前置](../../.agents/skills/decision-records/SKILL.md#工具运行前置)安装。

## 本地 Issue 草稿

需要继续讨论目标、范围或做法时，先在[草稿目录](issue-drafts)按问题查找并续写。新稿用首次记录的 UTC 日期命名：`YYMMDD-<主题英文短名>.md`。能一起回答的问题可以合写。只需查明事实时，直接用[调查报告](investigations)记录依据和适用边界。

草稿只在仓库内维护，**不代表已授权实施或对外发布**。已有公开反馈可链接原文；对外操作另按[跨仓贡献指南](../development/contributing.md)和授权处理。

新建时可复制[草稿模板](_resources/issue-draft.md)，用具体问题、日期和例子替换提示。只用可分享的材料。
有实质进展时更新判断和下一步，保留改变方向的关键理由。区分使用方诉求、维护者确认的选择和 Agent 建议。

### 调查与收束

- **讨论中**：有调查结果时，链接报告，只摘录它改变了哪项判断。形成长期取舍时，按[决策规则](#何时维护决策)及时记录。
- **搁置**：缺少依据时写明恢复讨论的条件。
- **已收束**：末节改为“结论与去向”，用可验收的例子说明取舍、理由、适用范围和剩余限制。决定不做也可收束。重议时注明哪个前提变了。示例见[托管任务控制](issue-drafts/261223-hosted-task-control.md)。

需要实施时，把目标、范围和验收条件交给新建或已有的 [Change](../../.agents/skills/change-plan/SKILL.md)，再按授权改代码。进度记在计划中。草稿保留 Change 名称并链接长期依据，结项删除计划后仍可独立阅读。

## 何时维护决策

**选择方案前**，按问题[查阅相关决策和候选](#查询计划与决策)，对照现行契约核实原有理由是否仍然成立。

**决定形成或改变时**，按 [Decision Records](../../.agents/skills/decision-records/SKILL.md) 判断哪些取舍值得保留，及时维护相应记录。尤其留意设计前提被纠正、职责转交给使用方，或因兼容性放弃更简单方案的情况。

讨论或 PR 评审也能形成长期决定。记录时区分备选方案和已采用的方向。已采用但尚未落地的方向可供后续设计参考，实施范围仍由当前任务确定。

## 交付前反查

**如果对话和临时计划都不在了，下一位维护者还能找到这次决定及其理由吗？**

1. 对照讨论结论和实际改动，检查新增、改变或删除的行为。同步受影响的用法，补齐实施中形成的长期取舍。
2. 核对相关候选是否已被采用、原决定是否需要修订。依据现行契约、实现和验证结果，确认完整方向落地后才标为已对齐。
3. **实施 Change 时**，勾选任务前对照设计和任务说明，把只留在计划里的长期理由补入相应决策。实施步骤和验收过程留在计划中。

## 按主题追溯讨论

以下材料记录当时的问题、证据和取舍。核对当前行为时，回到[对应领域](../document-navigation.md#按改动找入口)。

- **插件组合**：[怎样按需求找到工具](issue-drafts/261226-search-by-need.md) · [从插件和动作找到能力、示例和文档](issue-drafts/261227-describe-plugins-and-entries.md) · [谁给函数加上命令或动作](issue-drafts/261226-compose-without-project-model.md)。
- **插件职责**：[哪些小插件需要调整职责](issue-drafts/261227-review-plugin-responsibilities.md) · [目录外依赖与仓库目录职责](investigations/261225-review-project-boundaries.md)。
- **设置与插件**：[共享设置和对象存储](issue-drafts/261224-plugin-settings.md) · [默认值与回调](issue-drafts/261225-settings-requests.md) · [可选插件](issue-drafts/261224-optional-plugin-bindings.md)。
- **构建和管理**：[哪些转换会丢清单字段](investigations/261226-manifest-field-loss.md) · [根清单专项中 Bun 报告为何触发请求限额](investigations/261229-trace-bun-metafile-limit.md) · [版本与发行](issue-drafts/261225-prepare-project-releases.md) · [管理动作与失败传播](issue-drafts/261224-compose-management-actions.md)。
- **宿主与环境**：[实际 JR 版本与选版、切换的区别](issue-drafts/261227-identify-jr-host.md) · [切换宿主和 JR_HOME 时，搜索与调用选中哪个插件](investigations/261228-switch-jr-environments.md)。
- **运行与交付排障**：[文件用途、安装条件与执行边界评审](investigations/261227-review-delivery-and-execution-boundaries.md) · [版本误判、附件失败与托管接入的对照](investigations/261227-trace-runtime-and-attachment-failures.md)。
- **托管与设置**：`5faa2ea` 的[两种制品接入对照](investigations/261228-compare-hosted-plugin-artifacts.md)和[默认取值的绑定、额度与取消](investigations/261229-trace-settings-execution.md) · [离线检查、显式取值与受信组合换版复验](investigations/261229-verify-hosted-settings.md)。
- **调度与托管**：[任务控制](issue-drafts/261223-hosted-task-control.md) · [调度变更的影响](issue-drafts/261223-scheduling-impacts.md) · [调度中心选型](investigations/261213-simplify-generate-service.md) · [常驻应用与触发实验](investigations/261218-embed-runtime-and-triggers.md)。
- **工程方法**：[开发反馈与回归保护](issue-drafts/261223-development-feedback.md) · [Cordis 选型与 DSH 定制](investigations/261223-trace-cordis-and-dsh-lifecycles.md) · [两版核心对照](investigations/261223-evaluate-cordis-for-jr.md)。
