# Proposal

为 [#28](https://github.com/zxyycom/just-run/issues/28) 规划 System One 的详细用量统计，分开比较展开文本与原始附件。

## Why

只换图片压缩率就能改变正文大小；题目拆成多项会重复题面。仅看 JSON 大小或原题数，无法判断两次请求的差异来自哪里，等长题单也不一定相同。

## Outcome

调用方能在 `details: true` 时把 `check-media` 的预检与同一输入的单次统计对照，分别看到原始附件字节和展开后的文本字节，并按自己维护的题单分组。通道收到的请求不变。

## Scope

### Intended Change

由 System One 在准备和编码实际输入时计算两项计数，复用于详细预检和选定的 `onAttempt` 或 SQLite。用 [#27](https://github.com/zxyycom/just-run/issues/27) 的尝试标识在调用方本地关联题单，完整分组验收需该能力。

### Resulting Impacts

沿用 `requestBytes` 的正文口径；原始字节、文本字节和 token 各自独立。保持非详细模式、旧库和停记行为，预检不发请求、不落统计。图片尺寸、费用预测和分组策略留给使用方。

## Success Criteria

- A 换一张不同大小的图得到 C，文本量不变、附件量不同；同图把题面换成等长异文 B，能按本地映射分开。加长题面或展开重复项时，文本量按实际出现次数增加。
- 同输入的预检与两种统计目标分别一致，零字节区别于未采集。附件编码不混入文本量；无用量时不伪造 token 或费用。
- 统计不含材料、题面、选项、答案、路径或图片。与基线比较，通道请求逐项一致，不新增读取或发送。

## Affected Owners

[题目展开](../../plugins/extensions/system-one/src/questions.ts)、[协议](../../plugins/extensions/system-one/src/protocols.ts)、[媒体编码](../../plugins/extensions/system-one/src/media.ts)、[发送](../../plugins/extensions/system-one/src/action.ts)、[统计](../../plugins/extensions/system-one/metrics.ts)与[插件说明](../../plugins/extensions/system-one/README.md)。
