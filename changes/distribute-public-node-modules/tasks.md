# Tasks

先核对[三包契约](design.md#封包与依赖)，再组装候选并验证独立消费。清单只验收本仓交付；每项勾选前完成相应验证、说明及[知识交接](../../docs/records/README.md#交付前反查)。
已交接的实施证据和未覆盖范围见[阶段记录](design.md#implementation-observations)。

## Readiness

- [x] 0.1 对照[发行选择](../../requests/release.yaml)和[七文件契约](design.md#七文件候选)，核对三包身份、精确版本来源和既有验收点。
  Settings 跟 JR，Access 取 Object Store 版本，Metrics 自行定版；用不同版本检出误套 JR 版本的问题。
- [x] 0.2 追踪 [Access](../../plugins/extensions/object-store/access.ts) 的运行和声明依赖。验证[声明与资源布局](design.md#access-的声明与资源)能保持 SQL 相对路径；确认不需要完整插件、`defaults` 或 Settings。

## Implementation

- [x] 1.1 从本批 JR 构建的 `packages/settings` 制包，验证四个导出和声明，`ajv`、`yaml` 外置。Metrics 沿用[独立库制包](../../scripts/pack-library.ts)，核对根入口和类型。
- [x] 1.2 为 `@just-run/object-store-access` 交付根 ESM、完整声明树及同级 `index/*.sql`。单装验证，无 Settings 或其他仓内链接；复查原完整插件和[单选模块](../../docs/testing/integrations.md#单独交付-node-入口)未退化。
- [x] 1.3 将三包接入[候选组装](../../scripts/release.ts)和[附件验收](../../tests/distribution/release-assets.integration.ts)。
  七个文件、六条有序摘要；验收前后核对原件，失败不移交残缺目录。
- [x] 1.4 同步 [Release JR](../../.github/workflows/release.yml) 的 Linux 检查、制品交接、Windows 核验和发布附件列表。
  按实际包版本核对精确集合、制品 ID 和清单摘要，保留手动预演只读、标签发布条件和失败不重建约束。
- [ ] 1.5 提供独立 TS 示例和可复跑的候选消费检查。输入是本批已生成的包和消费声明，覆盖首次选版、换机冻结恢复、编译、离线搬移、换版和回退。加入有区分力的坏件对照。
- [ ] 1.6 从 README、插件索引和三包说明链接到消费步骤；维护[构建](../../docs/development/build.md)、[发行](../../docs/development/releasing.md)和专项复跑入口。
  写清取件前提、信任来源、锁文件、部署边界和失败处理；核对随版资料与示例路径，不把候选当作现有正式版。

## Verification

- [ ] 2.1 按[隔离要求](../../docs/testing/strategy.md#隔离与证据)复跑 `bun run gate --scope distribution --scope integrations` 并补验遗漏。
  按[本机复验候选](../../docs/development/releasing.md#本机复验候选)查版本、跑全门禁、在新目录生成候选并复核摘要。保留原三件安装、升级与失败恢复的结果。
- [ ] 2.2 **原件交接**：核对七文件和每个归档的身份与内容。用副本验证漏件、多件、错版、同名换件、连同清单替换均被拒绝；本地复核工作流条件、下载校验与点名上传清单，不执行远端发布。
- [ ] 2.3 **冷恢复**：仓库外单装各包，再按[消费步骤](design.md#从来源到项目锁)用 pnpm 11.9.0 与 `file:` 依赖联验。
  换空目录和空缓存，按原记录取件、验摘要、冻结安装。核对锁未变、实际导入位置和版本，严格 NodeNext 检查和编译通过，错误用法被拒绝。
- [ ] 2.4 **离线搬移**：只转移部署内容，移开构建目录和取件缓存，在新进程中复核非默认设置、PNG、目标、模拟确认后 `readLinks` 命中和 Metrics 一条记录。
  比对两次恢复结果。移除测试副本 SQL 后正例应失败；无真实凭据、外联或上传。
- [ ] 2.5 **升级和回退**：用身份与内容可区分的两批原包演练 A → B → A，逐次核对来源、锁、摘要、加载版本与结果。缺包、错依赖或同版换件应拒绝且 A 可复用。
  可用隔离试版作对照，说明模拟范围，不写回源码版本。
- [ ] 2.6 **本仓交接**：从消费入口复查步骤、随包材料和链接；独立发现能力按[角色试用](../../docs/testing/strategy.md#角色试用)另报。
  核对计划与决策，记录平台、命令、候选身份、通过和未验项。只在完整方向已落地且核实后调整对齐状态。

## 最终提交后的交接

本仓验收不以远端结果为前提。仅主代理在最终主线提交后无标签运行一次 `workflow_dispatch`，另记提交、运行 ID、制品 ID、摘要、Linux 和 Windows 实测范围及发布作业跳过。失败停止报告，重跑另取授权。

按[原用例](../../docs/development/contributing.md#验收与关闭)交接证据与限制，仅已解决的 Issue 由主代理处理。预演、正式发布和下游实际取件分别举证；本次不建标签、不发正式版，不声称用户已取得正式附件。
