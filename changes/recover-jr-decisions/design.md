# Design

从历史材料提取决定，再用今天的使用路径反查它是否仍然成立。

## Context

在基线 `9e6eb82` 的 213 次提交中，32 次结项提交移除了 38 份设计。读取删除前的设计和任务，发现有些已采用的判断只留在计划或候选里。

## Goals / Non-Goals

找回会影响下一次选择的理由。保持现行用法及工程规则的归属，不把单个插件的实现或用户的暂时偏好上升为全局要求。

## Decisions

### Intended Change

1. 从既有候选和正式正文开始。保留仍有效的原意，澄清范围；采用方向发生变化时单独记录实际后继。
2. 对照历史方案、用户已明确的选择、现行文档和行为证据。只有能整体核对的现行方向才标为已对齐；未决的判断与实施细节分开处理。
3. 按[恢复依据](#恢复依据)区分补建、完善原记录和维持原状。

### Resulting Impacts

用决策 CLI 更新状态、索引和演进关系。搜索验证能否找到判断，追溯验证前后关系，全量检查验证集合一致性。

## Risks / Trade-offs

历史材料只能证明曾讨论或实现过某个方案。例如，早期请求语法的设计动机不能代替整个 JR 的定位。核对时优先保留有依据的局部取舍。

## Open Questions

无。

## 恢复依据

从 `git rev-list --objects 9e6eb82 -- docs/records/decisions` 列出的历史正文中提取 ID，与基线的 38 条有效记录、5 条归档和 5 条候选对照，差集为空。另查直接提交，重点核对 `v0.2.0..9e6eb82` 的 38 次提交。下表的修订号指向采用依据，记录建立时间以实际写入为准。

### 沿用五条候选

| 记录 | 采用依据与边界 |
| --- | --- |
| [重复请求与 DSL](../../docs/records/decisions/261215-focus-just-run-on-repeatable-requests.md) | `763ee68`、作者关于生图和视频的说明、三镜头预览。限定为请求写法的检验，不用批量调度定义整个 JR。 |
| [外部受理](../../docs/records/decisions/261215-save-intent-and-reconcile-acceptance.md) | `763ee68`、`728c2b7` 和托管恢复。宿主保存回执与插件保存上游尝试是两次确认，独立于检查点格式。 |
| [调用共享](../../docs/records/decisions/261215-share-calls-by-explicit-key.md) | `1f7cfa3^:changes/embed-jr-runtime/design.md` 已引用候选。对照 `src/runtime.ts`，补明绑定、修订、等待者和未确认状态，区别于模块加载。 |
| [按依赖停发](../../docs/records/decisions/261215-stop-dispatch-by-dependency.md) | `763ee68`、`8c98114` 和普通动作故障工作流。插件区分外发轮次，服务保存依赖状态；明确故障与可关闭的连续计数分别判断。 |
| [回调双方校验](../../docs/records/decisions/261216-validate-callbacks-at-use.md) | `168bca1`、回调声明与运行库。契约引用规则未涵盖空占位、双方验收及共享结果仍需逐调用方校验。 |

### 补回独立判断

| 记录 | 采用依据与边界 |
| --- | --- |
| [独立工作区](../../docs/records/decisions/261222-maintain-jr-from-its-own-checkout.md) | `05e8f85`、`8ac3a45`、`ac044ed`、用户确认的独立维护经验。只记录维护前提，未代替其他计划结项或宣称逐平台重验。 |
| [跨仓协作](../../docs/records/decisions/261222-review-contributions-by-use-case.md) | `1dd01c9`、`274ee0c` 和贡献指南。使用方给出场景，JR 维护者选择方案并反馈；不固化某次 PR 的处理方式。 |
| [命令输入](../../docs/records/decisions/261222-let-commands-read-external-inputs.md) | `aea122c:changes/bind-structured-cli-inputs/design.md` 和同名字段用例。绑定参数、读取业务文件与传输附件分属不同职责。 |
| [生成流程](../../docs/records/decisions/261222-compose-generation-in-caller-projects.md) | `cdb5b9a`、`8c98114` 和用户决定。替代原 Generate 分层，延续渠道归属。默认项目如何组合插件已有记录。 |
| [R2 复用](../../docs/records/decisions/261222-reuse-confirmed-r2-objects.md)及[受信交付](../../docs/records/decisions/261222-keep-r2-access-at-delivery.md) | `8cf7113`、`3a73dd0:changes/simplify-r2-client/design.md`、`18ee06b`、`9e6eb82`。复用确认和交付权限可分别变化；仅记录 R2 的选装与凭据边界。 |
| [采集质量](../../docs/records/decisions/261222-report-sampling-quality-separately.md)及[轮转证据](../../docs/records/decisions/261222-preserve-evidence-on-recording-rotation.md) | `6945372`、`1ca7fb9`、`e45fd3b`。采样缺口与接收方漏收封块是不同问题，分别由采集健康与接收清单核对。 |

### 沿用正式判断

- 作者说明的拆解与复用动机补入[第二个项目检验](../../docs/records/decisions/261218-design-for-the-next-consumer.md)，不再另写理念副本。
- `2faa179` 与内核记录支持在[托管准入](../../docs/records/decisions/261222-use-core-queue-for-hosted-admission.md)中明确“拓扑队列”。改序和等待的规则及两个前序保持不变。
- [JR YAML 范本](../../docs/records/decisions/261217-treat-jr-yaml-as-a-project-example.md)仍为已决定、未完整对齐。Windows 联调草案去留、插件发现进度和版本偏好没有形成新的通用规则。
