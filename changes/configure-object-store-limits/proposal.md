# Proposal

本计划按 [Issue #13](https://github.com/zxyycom/just-run/issues/13) 让部署方调整对象存储限额，并在可控资源内完成大文件交付。

## Why

同一流程既要分享图片，也要交付大视频。仅提高单件常量，动作声明和回执仍会拒绝；仅放开校验，上传又会把所有不同内容的字节快照留在内存中。使用方不应因为文件大小改用另一套回执。

## Outcome

受信部署方能分别设置单件字节数、每批位置数和去重后总字节数。相同授权下，各入口按同一规则检查、准备、复查和出链，普通请求不能提额，核验后原件被替换也不会误发新版本。分享时按本次需要选择链接时长。

## Scope

### Intended Change

由受信设置、执行环境或完整 Node 参数提供部署策略。准备阶段对核验过的快照按需上传，交付时按[链接时长决策](../../docs/records/decisions/261224-separate-link-ttl-from-object-expiry.md)复核本次授权期限。

### Resulting Impacts

命令、动作和 Node 包共用限额，回执及确认索引须支持大件和逐次签名。单件取回另行验收。保持 JR 的请求、托管附件和调度行为。

## Success Criteria

- 默认上限为单件 10 MiB、每批 32 个位置、去重后共 64 MiB。逐项测试恰好达限和多 1 字节或 1 个位置，其余两项保持在限额内。提高及收紧后，同样对照路径、附件和回执。越限说明触发项和生效值，整批不上传。
- 依次把三项上限设为 128 MiB、64 个位置、192 MiB。用不同内容的 A（96 MiB）、B（80 MiB），按 A、B、A 输入，返回 `files: 3`、`distinct: 2`、`bytes: 184549376`。三处引用依序保留，后续复查和授权出链成功。
- 用模拟存储验证原件替换、摘要冲突、取消、故障重试与清理。交付峰值内存和临时盘的预算及实测对照，不能只报告大文件传输成功。
- 同一回执按默认值、短时长和长时长签发，拒绝超限与已知存活时间不足。清理日期未提供时允许正常使用，异常日期和过期确认不能当作缺省。

## Affected Owners

[对象存储插件](../../plugins/object-store/README.md)、[Node 和 JR 接入](../../plugins/object-store/integration.md)、[集成验证](../../docs/testing/integrations.md#私有-r2-对象存储)、[出链决策](../../docs/records/decisions/261224-separate-link-ttl-from-object-expiry.md)。
