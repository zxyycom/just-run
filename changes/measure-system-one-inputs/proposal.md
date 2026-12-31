# Proposal

[#28](https://github.com/zxyycom/just-run/issues/28) 的实施计划：让 System One 调用方能分辨输入量变化来自展开文字还是附件。

## Why

只换图片压缩率就能改变正文大小；题目拆成多项会重复题面。仅看 JSON 大小或原题数，无法判断两次请求的差异来自哪里，等长题单也不一定相同。

## Outcome

开启 `details: true` 后，调用方能把 `check-media` 与同一输入的发送统计逐项对照，分别比较展开文本、原始附件和请求正文的字节数，再按本地题单组比较多次尝试。通道收到的请求不变。

## Scope

### Intended Change

详细媒体预检增加 `textBytes`，详细发送统计增加 `textBytes` 和 `attachmentBytes`。两处共用展开与编码结果的计量规则，沿用 `requestBytes` 的紧凑 JSON 口径。

调用方用 [#27 的尝试号](../../plugins/extensions/system-one/README.md#按尝试号核对统计)在本地关联题单。每次换新号，组名不进请求或统计；计量本身不要求传号。

### Resulting Impacts

- 更新 `onAttempt` 契约，兼容 #27 前的旧表和只补过尝试号列的中间表。已开启详情时，即使未传号，严格回调也要接受新增计量字段。
- 普通检查仍不读附件，预检不发送、不记统计。保持执行回执、非详细模式、停记和单目标行为。图片尺寸、费用预测和分组策略留给使用方。

## Success Criteria

- A 换一张不同大小的图得到 C，文本量不变、附件量不同；同图把题面换成等长异文 B，能按本地映射分开。加长题面或展开重复项时，文本量按实际出现次数增加。
- 同输入的预检与两种统计目标分别一致，零字节区别于未采集。附件编码不混入文本量；无用量时不伪造 token 或费用。
- 统计不含材料、题面、选项、答案、路径或图片。与基线比较，通道请求逐项一致，不新增读取或发送。

## Affected Owners

- [计量口径](../../plugins/extensions/system-one/README.md#比较输入量)与[分组演练](../../plugins/extensions/system-one/examples/system-one-composition.md#在本地按题单分组)。
- [题目展开](../../plugins/extensions/system-one/src/questions.ts)、[文本计量](../../plugins/extensions/system-one/src/plan.ts)、[协议](../../plugins/extensions/system-one/src/protocols.ts)和[媒体编码](../../plugins/extensions/system-one/src/media.ts)。
- [预检与发送](../../plugins/extensions/system-one/src/action.ts)、[公开契约](../../plugins/extensions/system-one/resources/schemas)、[统计写入](../../plugins/extensions/system-one/metrics.ts)和[统计表](../../plugins/extensions/system-one/resources/sql)。
