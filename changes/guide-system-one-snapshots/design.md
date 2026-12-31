# Design

把更新写成先验证候选、再切换一个路径的演练。每一步都给出读者能自行核对的结果。

## Context

[模型参数样本](../../plugins/extensions/system-one/examples/model-snapshot.json)有 `baseten/bison-1` 的两条路线；[AA 样本](../../plugins/extensions/system-one/examples/benchmark.json)是 `example/unlisted`，不能靠前者的 `aaDecisionIndex` 判断后者是否已加载。
[读取器](../../plugins/extensions/system-one/src/snapshot.ts)合并了读取失败和 JSON 语法错误；[模型查询](../../plugins/extensions/system-one/src/models.ts)无候选时可能根本不读参数文件。

## Goals / Non-Goals

给使用方可逐项查证的操作路径，不保证外部资料真实性或账户可用性。数据源由用户授权，不复制未获准内容，不在教程中抓取数据或刷新通道。

## Decisions

### Intended Change

1. 参数从获准的供应商规格或价目表按型号、网关和计价单位整理，区分未知与免费。AA 从获准报告对照版本、日期、型号、指标和分项权重，核对[读取约束](../../plugins/extensions/system-one/src/benchmarks.ts)。来源和采集日期留在本机旁注，不假设程序会验证来源。
2. 在独立会话用绝对路径覆盖一个快照变量，另一份固定为已知样本。用 `system-one models baseten/bison-1` 查网关，用 `system-one benchmarks aa example/unlisted` 核对评测。分别制作旧版、坏候选和修正版，展示切换和还原前后的字段。
3. 无配置时查默认结果；遇到相同的读取错误，先独立确认文件存在且可读，再本地解析 JSON，最后由真实命令校验字段。不要许诺命令能直接区分所有错误。

### Resulting Impacts

说明 [Settings](../../plugins/extensions/system-one/docs/settings.md#受信本机设置) 中环境变量优先、空值和取消覆盖的区别。只在试读成功且获准后才调整日常路径，保留旧路径及文件。新增专题若不在插件 `files` 中须显式加入，从安装版 README 验收。

## Risks / Trade-offs

对着源码跑通不能证明随包可用。配置取值可能执行动作，演练用独立 Home 和固定字面量，不触碰用户真实设置。不要用退出码或未命中筛选替代字段核对。

## Open Questions

无阻塞问题。以实际安装包中的样本路径和命令输出校正文案。
