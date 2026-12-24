# 同一份对象回执能否分别签发 5 分钟和 2 小时的链接？

状态：已收束 · 更新：2026-12-24

## 起因

下游服务有的立即取图，有的排队处理视频。同一存储配置下，受信发送端希望在交付时选择链接时长，而不是为每种任务配置一个存储目标。

## 思路怎么变了

[现有确认索引](../../../plugins/object-store/confirm.ts)只保存确认时间和复用截止时间。后者取一小时与距清理尚余 15 分 30 秒这两个界限中较早的一个。仅改签名参数，无法从旧记录推断对象是否还够用两小时。

[R2 预签名](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)限制的是授权时间。对象计划清理时间另看 `x-amz-expiration`：[R2 生命周期规则](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)变更后，旧对象的值可能延迟更新；[S3 HeadObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html) 在适用过期规则时提供日期。缺少日期既不能证明对象不存在，也不能证明永久保留。

## 结论与去向

原先考虑把清理日期作为出链前提，但这会让长期存储的使用方为正常分享额外配置清理规则。已决定[按本次需要签发，日期未知时允许出链](../decisions/261224-separate-link-ttl-from-object-expiry.md)，暂不增加严格模式开关。[当前实现](../../../plugins/object-store/r2.ts)仍固定签发 15 分钟链接，且要求确认清理期限。

实施时用同一回执对照：确认有效、远端未给清理日期时，省略 TTL 按初始默认值 15 分钟出链；已知只剩 40 分钟时，5 分钟可以签，2 小时应拒绝。旧索引未保存清理日期，不能据此断言远端未返回日期，证据不足时重新查询。[直接取回](261224-object-retrieval.md)单独验证下载结果。
