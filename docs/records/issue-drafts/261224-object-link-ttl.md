# 同一份对象回执能否分别签发 5 分钟和 2 小时的链接？

状态：已收束 · 更新：2026-12-24

## 起因

下游服务有的立即取图，有的排队处理视频。同一存储配置下，受信发送端希望在交付时选择链接时长，而不是为每种任务配置一个存储目标。

## 思路怎么变了

旧确认索引只保留确认与复用期限，把确认后的一小时和清理前的固定签名余量合成一个截止时间。仅改签名参数，无法从旧记录推断对象是否还够用两小时。

[R2 预签名](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)限定授权时间；对象的计划清理由 [R2 生命周期规则](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)决定，适用时可从 [HEAD 的 `x-amz-expiration`](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html) 获知。没有清理日期，只能判断保留期限未知。

## 结论与去向

原先考虑把清理日期作为出链前提，但这会让长期存储的使用方为正常分享额外配置清理规则。`configure-object-store-limits` 按[出链决策](../decisions/261224-separate-link-ttl-from-object-expiry.md)让 `share` 和 `url` 支持[按次选择时长](../../../plugins/extensions/object-store/README.md#选择命令)，日期未知时允许出链。

例如，同一回执在确认有效、远端未给清理日期时，省略 TTL 按内置默认值 15 分钟出链；已知只剩 40 分钟时，在部署策略允许的前提下，5 分钟可以签，2 小时应拒绝。[确认索引](../../../plugins/extensions/object-store/confirm.ts)分开保存确认期限和清理期限，旧索引记录按未命中重新确认。验证见[对象存储联验](../../testing/integrations.md#私有-r2-对象存储)；[直接取回](261224-object-retrieval.md)按本次读取和内容校验判断成功。
