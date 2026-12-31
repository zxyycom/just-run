# Design

按实际展开的文字和编码时读取的附件分别计量，用事前尝试号核对同一题单的多次发送。

## Context

`05adf08` 已支持 [#27 的事前尝试号](../../docs/records/decisions/261231-correlate-system-one-attempts-locally.md)。当时只有媒体预检返回原始附件量，详细发送统计只有正文和响应的字节数。正文还含结构、转义和附件编码，减去原始附件量也得不到文本量。

## Goals / Non-Goals

让调用方能从实际请求独立复算输入量。题单分组由调用方决定，不从长度或内容指纹推断。字节数不代替供应商报告的 token 或费用。

## Decisions

### Intended Change

`fb429df` 实现了[展开输入计量决策](../../docs/records/decisions/261231-measure-system-one-expanded-inputs.md)（`5d168d1`）。[媒体预检与发送](../../plugins/extensions/system-one/src/action.ts)各自编码本次输入，按同一规则取数：

- `textBytes`：材料取 Vercel 的 `stateParts` 或 OpenRouter 的 `state` 中的文字，原生单段只计一次。加上展开题目的 `instructions` 和 `criteria` 中的判断、选项或评分说明。
- 按出现次数累计 UTF-8 字节，包括定位标记、秒区间说明、拆题指令及分隔符。拆题后不另加原题。题目和选项键、路由、类型、单位、周期等参数不计入文字。
- `requestBytes`：紧凑 JSON 正文的 UTF-8 字节数，含结构、转义开销和附件编码。
- `attachmentBytes`：复用 `encodeInput` 读到的原始字节数，重复引用逐次累计。预检与执行分别读附件，计量不额外打开文件、解码 Base64 或序列化正文。
- 调用方逐次生成新号，先存「`attemptId` → 本地题单组」，再按号查统计。组名不进请求和事件，尝试号与计量字段不进通道。

### Resulting Impacts

- **预检与结果**：普通检查仍不读附件。`check-media` 始终返回附件与正文字节，开启详情才增加文本字节。预检不发送、不记统计。执行回执不增加文本或附件字段。
- **发送统计**：详细模式下，[事件](../../plugins/extensions/system-one/resources/schemas/attempt.schema.json)带三项输入量，发送失败仍可记录已知值。非详细事件省略字节字段，传号仍有效。停记优先，显式回调与 SQLite 二选一。
- **存储**：在 #27 的写事务中按需补齐 `attempt_id`、`text_bytes`、`attachment_bytes`，同步[按列写入](../../plugins/extensions/system-one/resources/sql/insert-request.sql)。新列可空，旧行不回填。未采集、未知用量和费用存 `NULL`，实测无附件存 0。

## Risks / Trade-offs

预检和统计共用算法，彼此相等不能证明计数正确。验收按合成通道收到的内容独立复算，并与原发送对象逐项比较。

已开启详情的[旧严格回调](../../plugins/extensions/system-one/README.md#可选统计)须接受新增的 `textBytes`、`attachmentBytes`。省略 `attemptId` 不能恢复旧详细事件；拒收只告警，保留判题结果，不换目标、不补发。

## Open Questions

无。

## Implementation Observations

### 换题、换图与拆题

Linux x86_64（WSL2），Node 26.8.2、Bun 1.4.4、SQLite 3.53.4。隔离用户目录与 `JR_HOME`，只用合成通道和临时库。

`fb429df`：`node --test --test-concurrency=1 plugins/extensions/system-one/test/*.test.ts` 通过 83/83。

按[分组示例](../../plugins/extensions/system-one/examples/system-one-composition.md#在本地按题单分组)用 OpenRouter `typesafe/jev-1.16` 和两张合成 JPEG，逐次换号。下表为详细预检、回调和 SQLite 分别核对一致的字节数：

| 输入 | 本地组 | 文本 | 原始附件 | JSON 正文 |
| --- | --- | ---: | ---: | ---: |
| A 原题 | G1 | 36 | 631 | 1047 |
| B 等长异题 | G2 | 36 | 631 | 1047 |
| C 只换图 | G1 | 36 | 883 | 1383 |
| D 加一个汉字 | G3 | 39 | 631 | 1050 |
| E 拆成两项判断 | G4 | 307 | 631 | 1358 |

A、B 三项相等却不同组，A、C 同组却大小不同。E 的文字为 `15 + 2 × (119 + 21 + 6) = 307`，只数原题会漏掉重复指令。随包 `$offline` 只答前四行的判断题；E 在示例中只预检，发送验证另用逐项应答的替身。

- [计量测试](../../plugins/extensions/system-one/test/inputs.test.ts)另用小样本。两协议的多字节与转义样本按材料、选择、判断、评分手算均为 `9 + 11 + 9 + 24 = 53` 字节。
- 与 `05adf08` 独立对照，两协议的完整通道请求不变。重复引用同一附件按次计量，没有多读文件或多发请求。
- 预检零发送零统计，停记不追加。传输和解码失败仍可查到已知输入量。非详细事件省略字节，库中未测字节和未知用量、费用为 `NULL`；两种统计均未见业务原文。

### 旧版与制品

源码对照使用 `ce0f2f1` 和 `05adf08` 两代写入端。`feba8b1` 制品联验中，23 列旧库和 24 列中间库均升至 26 列。新旧端交替追加后分别为 5、6 行，原记录保留；插入失败连同补列回滚。

两代严格回调均接受未传号的普通事件，改为 `details: true` 后均拒收。判题仍成功，只告警，未回退写库或补发。

System One 目录从 `feba8b1` 到 `9f1f582` 无差异。两版均按[离线消费专项](../../docs/testing/integrations.md#离线安装-system-one-消费项目)构建并安装（Linux x86_64、pnpm 11.9.0）。`out` 指向各自独立的 JR 0.3.0 构建目录：

```sh
bun run build "$out"
node plugins/extensions/system-one/test/consumer.integration.ts "$out"
```

两次专项均通过。未装 Metrics、Magpie 的 System One 0.9.3 对纯文本做详细媒体预检，得到 `textBytes: 39`、`attachmentBytes: 0`。执行回执带号验证的是 #27，不能代替计量比对。

`9f1f582`（内核 `6f8563c`，pnpm 12.4.2）运行 `bun run gate --all --plugin extensions/mihomo --plugin extensions/system-one`。
主线及两个插件共 13 项通过，含 System One 11 个测试文件。

以上为本地源码和隔离制品证据，未验证其他平台、真实供应商、计费或生产部署。
