# Design

按实际展开的请求计量，不用正文总大小减去附件大小来猜文本量。

## Context

[计划准备](../../plugins/extensions/system-one/src/plan.ts)会改写材料和题目。[预检和发送](../../plugins/extensions/system-one/src/action.ts)共用编码，但仅预检取出 `attachmentBytes`。现有 [Attempt](../../plugins/extensions/system-one/resources/schemas/attempt.schema.json) 可带正文和响应字节，SQLite 另存题数与候选数。

## Goals / Non-Goals

详细模式下给出可手算、可复查的口径。保留原有预检返回字段和不读媒体的普通检查。无需记录文本样本、内容指纹或推断供应商分词规则。

## Decisions

### Intended Change

- 拟按协议实际选中的材料文字、展开后题面和选项说明等内容字符串的 UTF-8 字节求和。重复发送的文字逐次计入，原题不再另加。排除字段名、路由、技术标识、结构标点、JSON 转义开销和附件编码。逐类核对原生与拆题后的表示，标清合成指令和分隔符的计法。
- 附件取本次编码实际读取的原始字节之和，不重复读文件或解码 Base64。预检与执行从同一准备结果取值，详细发送尝试失败时也能统计已知输入。
- 调用方保存「随机尝试号 → 本地题单组」；同组不同号、等长异组均可比较。不复用组名作为尝试号，不发送组名或从题面计算识别码。

### Resulting Impacts

按 #27 落地后的接口核对标识和统计库兼容路径。更新检查结果、回调 Schema、表和[插入语句](../../plugins/extensions/system-one/resources/sql/insert-request.sql)，旧行缺测用空值，不回填 0。旧库和仅含关联字段的中间版都要可追加。说明严格回调如何升级。

## Risks / Trade-offs

统计与预检同时算错也可能彼此一致。需从合成通道收到的实际材料和题目手工列项复算，不能复用被测函数作为期望值。大附件不可因计数多构造一份正文。

## Open Questions

先列出两种协议下文字定位、原生选择与回退拆题的真实字段，锁定边界样本。若 #27 尚未落地，可先验计数，不以正文长度代替分组通过验收。
