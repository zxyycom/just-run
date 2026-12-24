# Design

把限额判断贯穿输入和回执，同时用有界的上传快照保持已核验版本。

## Context

[原件检查](../../plugins/object-store/originals.ts)按位置限制批次、按摘要统计字节，准备上传时保留内容快照。[动作声明](../../plugins/object-store/jr.yaml)和[回执解析](../../plugins/object-store/references.ts)也限制件数或大小。[已有对照](../../docs/records/issue-drafts/261224-plugin-settings.md#多文件合并和部署限额)中第 33 个重复位置在 CLI 和 JR 动作被不同层拒绝。

## Goals / Non-Goals

独立验收 [#13](https://github.com/zxyycom/just-run/issues/13)。覆盖命令、JR 动作、Node 客户端及批量出链各自支持的操作，单件 API 保持单件。不改 JR 请求正文、托管附件上限或调度内核。使用模拟存储验收，不接入真实账户。

## Decisions

### Intended Change

1. Object Store（OSS）声明三项限额、默认值和约束，负责执行部署策略。执行环境和受信 Node 显式选项复用同一规则。按[统一设置决策](../../docs/records/decisions/261224-unify-plugin-settings.md)，新增文件配置由 Settings 从受信部署来源读取，不另设计 OSS 限额文件格式。缺省沿用原值，非法配置明确拒绝；普通请求不能指定部署文件、扩大根目录或提高上限。
2. 静态声明校验形状和可靠的固定条件。动态上限必须由掌握执行策略的一端复核，预览未知时不宣称通过。覆盖原件清单、路径、附件、对象引用、[单件及签名入口](../../plugins/object-store/access.ts)；核查导出常量、帮助及错误文案，避免残留旧阈值。
3. 先核验整批再向上游发送。小件保留有界内存快照，大件按块核验并写入执行端独占临时区，按内容复用快照。上传只读核验过的字节，不按原路径重新取件。保留[条件创建、限时确认与结果不明的处理](../../docs/records/decisions/261222-reuse-confirmed-r2-objects.md)。

4. 分享与回执出链在执行前选择时长。确认新鲜度、清理日期和签名时长分开：旧索引无法还原日期，重新查询；新确认缺日期时允许出链，已知日期则核对时长和余量。签名前后都检查，不静默缩短。

### Resulting Impacts

- 批量入口分别用同一文件重复 33 次和 [A、B、A](proposal.md#success-criteria) 贯通 `check → prepare → resolve` 和出链。前者按默认上限 32 应遭拒，调高至 64 后应通过。核对摘要、引用顺序、请求次数和错误阶段。另将最后一件设为越限，验证前面各件也没有上传。
- 单件入口用同一文件对照调额前后。若 `fetch-object-from-receipt` 已交付，另用单件回执复验取回，不能把多件回执被拒误判为限额生效。
- 在隔离目录用同一并发、不同总字节数对照峰值 RSS、外部缓冲及临时盘高水位。检查 [R2 发送端](../../plugins/object-store/r2.ts)到模拟接收端没有整件重新缓冲。改变核验后的原路径，新内容绝不能以旧摘要发送；核对磁盘不足、取消和错误出口无遗留。
- 按[对象存储联验](../../docs/testing/integrations.md#私有-r2-对象存储)复验源码与独立制品。将配置示例、资源上界、预览限制及重试说明交给插件文档，记录支持平台与未覆盖条件。

## Risks / Trade-offs

流式读取不等于有界内存，去重索引、并发缓冲和 HTTP 发送均需计入。临时盘增加文件寿命及清理责任，不能把原件写到未授权位置。只靠上传前再次检查文件属性不足以固定版本。

## Open Questions

无。以每批 8 MiB 小件预算、两路并发、执行端系统临时目录为基线测量。静态预览只查形状，大小常量表示缺省值。
