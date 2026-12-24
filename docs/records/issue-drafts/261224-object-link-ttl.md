# 同一份对象回执能否分别签发 5 分钟和 2 小时的链接？

状态：已收束 · 更新：2026-12-24

## 起因

下游服务有的立即取图，有的排队处理视频。同一存储配置下，受信发送端希望在交付时选择链接时长，而不是为每种任务配置一个存储目标。

## 思路怎么变了

原确认索引只保存确认时间和复用截止时间。后者取一小时与距清理尚余 15 分 30 秒这两个界限中较早的一个。仅改签名参数，无法从旧记录推断对象是否还够用两小时。

[R2 预签名](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)限制的是授权时间。对象计划清理时间另看 `x-amz-expiration`：[R2 生命周期规则](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)变更后，旧对象的值可能延迟更新；[S3 HeadObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html) 在适用过期规则时提供日期。缺少日期既不能证明对象不存在，也不能证明永久保留。

## 结论与去向

原先考虑把清理日期作为出链前提，但这会让长期存储的使用方为正常分享额外配置清理规则。`configure-object-store-limits` 按[出链决策](../decisions/261224-separate-link-ttl-from-object-expiry.md)让 `share` 和 `url` 支持[按次选择时长](../../../plugins/object-store/README.md#选择命令)，日期未知时允许出链。

同一回执在确认有效、远端未给清理日期时，省略 TTL 按初始默认值 15 分钟出链；已知只剩 40 分钟时，5 分钟可以签，2 小时应拒绝。[确认索引](../../../plugins/object-store/confirm.ts)单独保存清理期限，旧记录须重新确认，不能当作远端未给日期。[直接取回](261224-object-retrieval.md)单独验证下载结果。
