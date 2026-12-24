# Design

复用对象引用和签名边界，直接下载到受控临时文件，校验成功后再无覆盖地交付。

## Context

[模拟试验](../../docs/records/issue-drafts/261224-object-retrieval.md)中，Node 客户端签发链接后，由调用方另发 GET 取回并校验副本。现有[回执](../../plugins/object-store/references.ts)含所属域内的键、摘要、长度和类型，不含原始文件名。[本地索引](../../plugins/object-store/confirm.ts)是限时确认缓存，不能按名称反查。

## Goals / Non-Goals

首版只接受单件回执，由受信 CLI 或 Node 调用方指定新的本机路径。沿用[现有配置与凭据](../../plugins/object-store/README.md#选择存储配置)，可独立验收。按名称、裸键、裸摘要或任意 URL 取件以及整目录恢复不在范围内。不给 JR 托管动作增加任意本机写入能力，不改变[托管附件取件](../../docs/hosting/files.md#按摘要取件)。

## Decisions

### Intended Change

1. 候选命令 `global-jr object fetch --profile work receipt.json ./copy.png`，回执沿用文件或标准输入；受信 Node 候选方法 `store.fetch(receipt, output, signal)`。两者共用一次取回操作，返回本机结果摘要而非链接。沿用现有配置选择和显式传参。
2. 复用回执校验，按选定授权域重新推导键，只访问已绑定端点。读权限独立于写权限，不读取上传根目录。通过[存储适配](../../plugins/object-store/r2.ts)在受信进程内取得签名 GET，拒绝跳转；不把缓存命中当作内容存在或完整的证明。
3. 流式写入目标同目录的独占临时文件，逐块计算摘要。超过有效限额或声明长度就中止并报错，不能截取前缀当作成功。仅在实际长度和摘要都匹配后，以不会替换已有目标的操作交付。取消或失败时释放响应、句柄和本次临时文件，不删除调用方文件。

### Resulting Impacts

- 直接下载不等同于对外签发完整有效期的分享链接。用即将到期但仍能读的模拟对象验证，保留现有分享时限与[受信端交付约定](../../docs/records/decisions/261222-keep-r2-access-at-delivery.md)。
- 在[现有联验入口](../../docs/testing/integrations.md#私有-r2-对象存储)记录 GET、PUT 次数、实际输出目录、内容及错误流。用同长度错内容、目标竞争和中途断流区分错误实现。检查随包 CLI、独立 `access.mjs` 和插件用法。
- 若取回先交付，`share-object-store-defaults` 复验配置选择，`configure-object-store-limits` 复验单件回执限额；不另设取回专用身份或常量。

## Risks / Trade-offs

先查存在再普通重命名仍可能覆盖并发创建的文件。不同平台或文件系统不支持安全发布时要拒绝操作，不能静默降级。远端报错和网络异常不能回显签名请求。

## Open Questions

Windows 和 Linux 各用哪种无覆盖交付原语，如何处理不支持它的文件系统？明确交付成功但临时文件清理失败时的结果，避免误报为可直接覆盖重试。
