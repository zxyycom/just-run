# Design

从安装入口找到同版资料，先用单次查询验证候选，再切换一个路径。每次切换和回退都复查两份详情。

## Context

[模型参数样本](../../plugins/extensions/system-one/examples/model-snapshot.json)有 `baseten/bison-1` 的两条路线；[AA 样本](../../plugins/extensions/system-one/examples/benchmark.json)是 `example/unlisted`。
[评测](../../plugins/extensions/system-one/src/benchmarks.ts)按完整型号关联。两份样本都已加载时，前者的 `aaDecisionIndex` 仍是 `null`。验证 AA 要查评测自己的型号和分项。

## Goals / Non-Goals

用合成样本演示如何安全替换本机文件。使用者核对来源、授权与时效；插件校验可读性与字段，不判定报价或评测是否真实，也不验证账户。演练不抓取资料、刷新通道或发送业务请求。

## Decisions

### Intended Change

1. [按行为归属维护正文](../../docs/records/decisions/261226-document-behavior-with-its-owner.md)。`2f99d64` 将更新步骤集中到[插件指南](../../plugins/extensions/system-one/docs/snapshots.md)，README 保留入口和原锚点。
   参数按型号和网关核对窗口、计价单位，区分零价与未知；AA 按报告核对版本、日期、指标和分项权重。来源、采集日期和换算依据留在本机旁注。
2. 隔离用户目录和 `JR_HOME`，用已知可用的样本作对照。候选另存，单次命令只覆盖一个绝对路径。试读成功且获准后才改日常设置，保留旧文件和原层取值；原本没有该项才撤销新增项。
3. `feba8b1` 补齐[安装后起点](../../plugins/extensions/system-one/README.md#找到随版示例)。按实际依赖别名查 `deps` 和 `show`，独立命令用 `show --artifact`，无 JR 时从随附 README 开始。
4. 首次试用暴露了查询帮助缺少更新线索。`935dff8` 用[命令描述生成帮助](../../docs/records/decisions/261227-generate-help-from-description.md)，分别写明设置和随版相对路径 `docs/snapshots.md`。
   两个子命令的 `docs` 均指向[选模型和协议](../../plugins/extensions/system-one/README.md#选模型和协议)，覆盖筛选、汇总和分项查询。`models --refresh` 另调授权动作，不用于更新快照。

### Resulting Impacts

- [离线交付](../../docs/records/decisions/261217-deliver-offline-usage-docs.md)：指南同时列入包的 `files` 和独立命令的 `resources.yaml`。按[查询结果](../../plugins/manager/docs/query.md#读取查询结果)从 `docs.entry` 打开说明，用 `resourceRoot` 找指南和样本，不能把空工作目录当资源根。
- [按需取值](../../docs/records/decisions/261225-select-settings-by-demand.md)：沿用[受信设置](../../plugins/extensions/system-one/docs/settings.md#受信本机设置)。环境变量优先于用户层和全局层。空字符串禁用该份，移除变量才恢复下层。取值可能执行动作，演练只用固定路径。
- 只改变说明、帮助和文档入口；命令签名、快照格式、设置来源与运行逻辑不变。以上既有决策均已对齐，本次没有新的长期取舍。

## Risks / Trade-offs

- [读取器](../../plugins/extensions/system-one/src/snapshot.ts)对缺件、无权限和 JSON 语法错误给出相同提示。先以同一用户读文件、解析 JSON，最后查详情验证字段。[型号查询](../../plugins/extensions/system-one/src/models.ts)无候选时可能跳过读取，空列表不是验证结果。
- **路径独立不等于故障隔离**。坏参数不妨碍查 AA；坏 AA 可能阻断型号详情。先恢复可用的 AA，或用 `system-one models --context 37` 单查样本参数。
- **旧版排障**：`feba8b1` 与 `935dff8` 均标为 `0.9.3`，应核对实际制品。帮助未提指南时，先查该版 README；若包中缺指南，沿用该版说明和样本，或另取带指南的完整交付物。既有安装不会自动补齐新帮助和文件。

## Open Questions

无待定设计。整体验收状态见[验证清单](tasks.md#verification)。
