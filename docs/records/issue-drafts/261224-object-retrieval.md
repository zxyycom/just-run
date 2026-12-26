# 上传到私有 R2 后，怎样一条命令取回原件？

状态：已收束 · 更新：2026-12-24

## 起因

使用者希望取回文件像上传一样方便。上传方可能保留了回执，也可能只记得文件名；接收方往往只有一条分享链接。这里讨论 [Object Store](../../../plugins/extensions/object-store/README.md)，不是从 JR 服务端按摘要[下载托管附件](../../../plugins/service/docs/requests/files.md#按摘要取件)。

## 思路怎么变了

原有[命令](../../../plugins/extensions/object-store/README.md#选择命令)已能交接回执或链接，但 `resolve` 只复查对象，`url` 只签发链接。在 Linux、Node 26.8.2、JR `f257ff8` 的模拟试验中，[Node 客户端](../../../plugins/extensions/object-store/access.ts)为已移走的 7 字节原件出链，随后由调用方 GET，所得副本的长度和 SHA-256 均与回执一致。未连接真实 R2。

把下载和校验合成一次操作，仍需先用已有信息选定版本和读取方式：

| 手里有什么 | 能确定什么 | 建议 |
| --- | --- | --- |
| 上传回执 | 目标域内的对象键、摘要、长度、类型及顺序 | 优先支持指定本机新路径取回并校验。回执本身不授予读权限 |
| 完整对象键或内容摘要 | 能在选定存储目标下定位内容，不含预期长度 | 先找完整单件回执 |
| 原文件名或旧路径 | 同名可能有多版，同一内容也可能有多个名字 | 当前[确认索引](../../../plugins/extensions/object-store/confirm.ts)只记确认状态，无法反查。若确实需要搜索，上传时另存私有名称、版本与回执的对应关系 |
| 有效分享链接 | 授予持有者临时读取权限，不需要 R2 配置 | 交给受信下载器并保护链接；需要核对版本时另取预期摘要，过期请发送方重新出链 |

## 结论与去向

`fetch-object-from-receipt` 采用**单件上传回执**：原件移走后，仍能按回执校验副本。[CLI](../../../plugins/extensions/object-store/README.md#取回单件)和[两种 Node 客户端](../../../plugins/extensions/object-store/docs/integration.md#在受信-node-进程内出链)沿用同一[存储目标](../../../plugins/extensions/object-store/README.md#选择存储配置)，由[受信端](../decisions/261222-keep-r2-access-at-delivery.md)提供读权限。取回以本次读取为准，不依赖[分享链接的时长](261224-object-link-ttl.md)。

验收应对照副本的长度与摘要，并在下载途中创建目标，确认对方文件不被替换。用[对象存储联验](../../testing/integrations.md#私有-r2-对象存储)复核。回执不含原始文件名；整批恢复目录需要另存名称、版本与回执的对应关系。
