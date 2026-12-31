# Design

调用方在发送前保存尝试号。System One 只把它带到详细执行结果和本次选定的统计目标。

## Context

在 `ce0f2f1`，同一份[离线请求](../../plugins/extensions/system-one/examples/offline/request.yaml)可以并发执行多次。SQLite 到写入时才生成 `request_id`，显式回调又不经过写库。回执丢失时，调用方没有事先掌握的查询条件。

## Goals / Non-Goals

解决单次尝试的本地归属。尝试号独立于 SQLite 行主键、JR 查重键和供应商受理凭证。重试另取新号，是否能重试须另查外部受理情况。

## Decisions

### Intended Change

`05adf08` 实现了[事前关联决策](../../docs/records/decisions/261231-correlate-system-one-attempts-locally.md)（`79067c7`，`5d168d1` 澄清详细回调边界）。

- 单次文件和 JR 请求共用[输入校验](../../plugins/extensions/system-one/src/request.ts)。顶层 `attemptId` 可省略；提供时须为小写 UUID v4，非法值在发送前拒绝。`match` 只检查格式，不用它选路线。
- `decide` 不把号码放进通道请求。仅详细执行结果带回所传号码，停记也可返回。脱敏事件记录 `stage` 和 `outcome`，传号时附上原号，不要求开启详情。
- [统计目标](../../plugins/extensions/system-one/metrics.ts)按停记、显式 `onAttempt`、已配置的 SQLite 依次选择。默认不记，至多通知一个目标；观察失败只告警，不换目标、不改判题结果、不补发。

### Resulting Impacts

- **旧库**：System One 用 `BEGIN IMMEDIATE` 取锁，在同一事务中查列、补列、建索引和追加，沿用 200 ms 等锁预算。`attempt_id` 建非唯一索引，原本无号的记录保留 `NULL`。
- **旧契约**：版本号不足以判断支持情况。先用 `system-one schema` 确认输入支持 `attemptId`，另核对严格的[结果消费方](../../plugins/extensions/system-one/resources/schemas/result.schema.json)和[统计回调](../../plugins/extensions/system-one/resources/schemas/attempt.schema.json)能否接受该字段。未传号时省略它。
- **与 #28 组合**：[详细计量](../../plugins/extensions/system-one/README.md#可选统计)独立生效。即使未传号，`ce0f2f1` 和 `05adf08` 的严格回调也会拒收新增的 `textBytes`、`attachmentBytes`。

## Risks / Trade-offs

号码到业务的映射由调用方保管。同号多行不能唯一归属。有记录只证明进入发送阶段，不证明受理或计费。停记、取消、统计失败可能查无记录，旧库首次成功迁移前还可能缺列，均不能据此补发。

## Open Questions

无。

## Implementation Observations

### 同题并发与失败边界

Linux x86_64（WSL2），Node 26.8.2、Bun 1.4.4、SQLite 3.53.4。隔离用户目录与 `JR_HOME`，只用合成通道和临时库。

`05adf08`：`node --test --test-concurrency=1 plugins/extensions/system-one/test/*.test.ts` 通过 79/79。

- [倒序测试](../../plugins/extensions/system-one/test/attempts.test.ts)分别选 SQLite 和回调。先挂起 A，让 B 先返回，再丢弃 A 回执。按事前号码查到 A、B 的输入用量分别为 1、2；故意复用 A 号后查到两笔 1、2。每个目标实际发送三次，按完成顺序配对或按号覆盖都会出错。
- 非法号、预检、发送前取消均零发送零统计。传输和解码失败同为 `failed`，阶段分别为 `transport`、`decode`。正常完成为 `done/ok`，拒答为 `done/refusal`。
- 发送中取消时 SQLite 留下 `transport/cancelled`；JR 取消可能阻止显式回调。若在回调写入后取消，仍可按号查回 `done/ok`。
- Vercel、OpenRouter 的完整请求与 `ce0f2f1` 一致。停记、缺 Metrics、回调抛错或拒收均未补发，未回退写库；统计及观察失败诊断未见业务原文。
- 并发首次写入保留旧行和独立主键，插入失败或提交受阻时补列一同回滚。等锁超时没有触发重发。

### 门禁与制品

`9f1f582`（内核 `6f8563c`，pnpm 12.4.2）运行 `bun run gate --all --plugin extensions/mihomo --plugin extensions/system-one`。
主线及两个插件共 13 项通过，含 System One 11 个测试文件。

在 `79067c7` 和 `9f1f582` 分别按[离线消费专项](../../docs/testing/integrations.md#离线安装-system-one-消费项目)构建并安装（Linux x86_64、pnpm 11.9.0）。`out` 指向各自独立的 JR 0.3.0 构建目录：

```sh
bun run build "$out"
node plugins/extensions/system-one/test/consumer.integration.ts "$out"
```

- 两次专项均通过。消费项目安装 System One 0.9.3，未装 Metrics、Magpie。`$offline`、`$send` 的签收题概率均为 1，后者详细回执带回原号。
- 另配 Metrics 0.1.0，`79067c7` 的插件与 `05adf08` 相同。23 列旧库升级到 24 列，新端追加、旧端回写后行数为 2 → 3 → 4。加入 #28 后复验，原号保留，重号仍不合并。

以上为本地源码和隔离制品证据，未验证其他平台、真实供应商、计费或生产部署。
