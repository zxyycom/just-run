# Proposal

本计划为 Object Store 增加单件回执取回，让用户在原件已移走时直接保存一份可验证的新文件。

## Why

现有 `resolve` 只复查对象，`url` 只签发临时链接。使用方仍要自己下载、限长、核验摘要并处理残留文件。JR 服务附件下载也不能替代私有 R2 取回。

## Outcome

受信用户凭完整单件上传回执、对应存储配置和读权限，通过一条命令或一次 Node 调用把原字节安全保存到指定新路径，不需要原件或上传权限。

## Scope

### Intended Change

实现 CLI 和 Node 的单件取回，流式核验后交付到本机新路径。

### Resulting Impacts

与上传共用目标、凭据、回执和限额。GET 与对外分享分开，不增加托管写盘动作。

## Success Criteria

- 模拟上传后移走原件。仅给读权限，分别在确认命中和索引为空时取回，核对输出大小与 SHA-256；不补传、不公开临时链接。
- 非本域、错误键、多件回执在下载前拒绝。缺件、截断、超长、摘要不符、中止和写入失败均不交付残缺目标，清理本次临时文件。
- 目标已存在或在下载期间由其他进程创建时，保留对方内容。独立 Node 与命令均能复验。

## Affected Owners

[命令和回执](../../plugins/object-store/README.md)、[Node 入口](../../plugins/object-store/integration.md)、[集成验证](../../docs/testing/integrations.md#私有-r2-对象存储)。
