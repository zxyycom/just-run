# System One 决策请求

用一份材料回答一道或多道题，按题目 ID 取回答案。需要 Node.js 24.18+。先试离线检查：

```powershell
system-one examples locate | system-one -
```

预期 `mode: check`。按入口替换命令名 `system-one`：

- **独立命令**：`node "/路径/system-one.mjs"`，保留资源布局。发送前[选择默认通道](docs/settings.md#选择默认通道)。
- **全局包**：`global-jr system-one`；需要短命令再用 `global-jr link system-one`。
- **项目包**：在项目根用 `global-jr exec --in . --from system-one -- system-one` 或[已挂载命令](#在-jr-项目中复用)，如 `jr review judge`。
- **Node**：[导入 inspect](#在-node-中离线检查)，无需 JR 或 Settings。

## 找到随版示例

安装器版的 `jr` 在项目内只查项目。Bash 用 `JR_INVOKED_AS=global-jr node "/安装根/just-run.min.mjs"` 代替 `global-jr`。

- 项目根：`global-jr show system-one --kind cli --from system-one --in .`。`--from` 填 `global-jr deps --in .` 的 `alias`。查全局都省略 `--in .`。
- 独立命令：`global-jr show system-one --artifact "/路径/system-one.mjs"`。无 JR 时以随附 README 所在目录为根。

`docs.entry` 指向 README。`--help=cli` 的 `examples/single.yaml`、`examples/match.yaml` 相对调用目录，请用 `resourceRoot` 拼出绝对路径。

## 选模型和协议

只查一项能力或比较评测时，用 `models` 和 `benchmarks`。查询快照时，[设置取值](docs/settings.md#受信本机设置)可能执行动作。已有材料和题目时，直接[按整份请求匹配](#按整份请求匹配)。

```powershell
system-one models --format vercel
system-one models --input image --question locate --native
system-one models google/gemini-decision-2
system-one benchmarks
```

- `models` 查[本地适配目录](resources/models.json)。协议、模态或题型拼错时提示可选值。合法[筛选](resources/schemas/models.schema.json)无匹配时，列表返回 `models: []`，指定型号则报错。
- `--context` 要求网关窗口至少容纳指定 token 数，未知窗口不匹配。列表与型号详情都只返回满足条件的网关。
- `--native` 查原生实现；`--question choice` 查单选，`multiChoice` 查多选。搭配 `locate` 时，`--input` 指定位目标。能判断图片内容的模型未必能框选。
- 内置目录标识已适配的协议和能力，不提供供应商报价、窗口或评测数据，也不保证账户能用该型号。型号详情的 `gateways` 列出各协议的本机参数，`aaDecisionIndex` 给出可选的评测综合分。
- `benchmarks` 列出评测体系，`benchmarks aa` 查汇总，加型号查分项和权重。返回值中，`metrics` 解释计分口径，`tasks` 对照能力分和实际表现。`adapted: false` 表示仅供比较。

### 用本机快照补充窗口、价格和评测

两类快照都可省略。缺参数时，`gateways` 中对应协议为 `null`，`match` 仍可返回路线，但 `contextTokens: null` 不能通过 `filter.context`。
未配置 AA 时，`benchmarks` 列表为空，`aaDecisionIndex` 为 `null`。

按[离线快照指南](docs/snapshots.md)用合成样本试读，再从获准资料整理本机 JSON，分别切换或回退模型参数和 AA 评测。

## 按整份请求匹配

运行 `system-one match request.yaml`，也可以直接试 `system-one examples locate | system-one match -`。只需 `input` 和 `questions`。

复用单次文件时，`model` 和 `format` 只标记当前路线（`current`）。要限定候选路线，用下表中的 `filter`。

每条 `matches` 记录对应一个型号和协议。以[图文混合题](examples/match.yaml)为例：框选和评分各一道，`issues` 显式允许拆成三个独立判断。看 `conversions` 确认转换的题目，`upstreamQuestions` 应为 5。

| 需要 | 输入字段 |
| --- | --- |
| 限定协议或已知窗口下限 | `filter.format`、`filter.context`，窗口单位为 token |
| 只看全题原生或需要转换的路线 | `filter.native: true` 或 `false`；省略时两类都列出 |
| 核对展开方式 | `details: true` 返回逐题计划和排除原因；没有匹配时默认给出原因 |

JR 预览 `$system-one.match` 时只检查外层字段和 `filter`，用 `system-one schema match` 查完整契约。匹配不读附件、不发送材料，也不验证账户。即使未限定窗口，读取[本机快照设置](docs/settings.md#受信本机设置)时也可能执行取值动作。
选定路线后去掉 `filter`，填好 `model` 和 `format` 再检查。

## 检查单次输入

[单次文件](examples/single.yaml)必填 `format`、`model`、`input` 和 `questions`。用 `system-one schema` 查契约。路径相对调用目录，`-` 表示标准输入。

限一份 UTF-8 JSON 或 YAML，最多 1 MiB，使用唯一字符串键，不含标签、锚点或别名。要用 `via` 或 `onAttempt`，改用[JR 请求](#在-jr-项目中复用)。

`input` 填文字，或在数组中按顺序混排文字和[附件](#检查附件与固定版本)。用 `system-one examples <题型>` 生成单次输入。

| 任务 | 入口与判断 |
| --- | --- |
| 选择一项或多项 | `system-one schema choice`。默认单选，`limit` 指定上限。原生能力优先；显式指定 `fallback: boolean` 才允许逐项判断 |
| 定位文本或媒体 | `system-one schema locate`。原文偏移按 UTF-16 计；[JR 媒体批次](examples/media.yaml)演示图片框选和音视频候选秒区间 |
| 判断、评分、提取、估计或预测 | 题型依次为 `boolean`、`score`、`extract`、`estimate`、`forecast` |

```powershell
system-one request.yaml
system-one check-media request.yaml
```

普通检查不读附件，含附件时返回 `requestBytes: null`。`account` 可填非空别名（英文字母、数字、下划线或连字符），由通道判断可用性。

返回的 `capability: registered` 表示本地已有适配；`unverified` 仅开放纯文本判断、单选和评分。按需在输入顶层设置：

- `strict: true`：检查和发送都要求已登记的型号与协议组合。
- `details: true`：`questionPlan` 按题目 ID 列出原生、候选单选或逐项判断。候选定位的 `none` 计入候选数，但不单独拆题。`check-media` 还可[比较输入量](#比较输入量)。
- `attemptId`：用事前随机号[核对统计](#按尝试号核对统计)。旧版先查 `system-one schema` 是否支持。

### 在 Node 中离线检查

使用 `global-jr pack` 生成的插件包，独立命令不含此模块。

只用 `inspect` 时，在新目录放入 `system-one.tgz`、`package.json`（如 `{"private":true}`）和以下 `pnpm-workspace.yaml`：

```yaml
ignoredOptionalDependencies: ["@just-run/settings", "@just-run/metrics"]
```

确认当前目录有自己的 `package.json`，用 pnpm 11.9.0 执行 `pnpm add ./system-one.tgz`。保存以下内容为 `check.mjs`，运行 `node check.mjs`：

```js
import { inspect } from "@just-run/system-one/inspect";

const result = inspect({
  format: "vercel",
  model: "google/gemini-decision-2",
  input: "包裹已签收。",
  questions: { arrived: { boolean: "包裹已送达吗？" } },
});
console.log(result.mode, result.questions[0]); // check arrived
```

`inspect` 同步执行普通检查，无效输入会抛错。

### 检查附件与固定版本

在 `input` 数组中写 `{file: parcel.png}`，用 [`mediaRoot`](docs/settings.md#受信本机设置) 或 `SYSTEM_ONE_MEDIA_ROOT` 指定素材目录的绝对路径。

`check-media` 读取附件，检查路径、文件头和合计 64 MiB 上限，不解码媒体、不发送。执行时重读。

要固定版本，在素材目录运行 `(Get-FileHash -Algorithm SHA256 -LiteralPath .\parcel.png).Hash`，把结果作为字符串写入附件的 `sha256`。

普通检查和 `match` 只校验摘要格式。`check-media` 和 `run` 分别核对读到的原始字节；任一附件不符，整份请求在发送前停止。

### 比较输入量

`check-media` 返回 `attachmentBytes` 和 `requestBytes`。`details: true` 时另列 `textBytes`，[发送统计](#可选统计)也采集这三项，发送失败仍可记录。

| 字段 | 计入的字节 |
| --- | --- |
| `textBytes` | 展开后材料文字、题面、判断和选项说明、评分等级的 UTF-8 字节。相同文字逐次计入 |
| `attachmentBytes` | 本次编码读取的原始附件之和。重复附件逐次计入，无附件为 0 |
| `requestBytes` | 请求正文的紧凑 JSON UTF-8 字节，含结构、转义和附件编码 |

文本含定位标记、秒区间说明和完整拆题指令（含空格与换行），拆题后不另加原题。不计字段名、题目和选项键、路由、类型、单位和周期等协议参数、JSON 结构与转义开销、附件编码。

字节数不能换算流量、token 或费用。等长异题或同题换图，按[本地题单分组](examples/system-one-composition.md#在本地按题单分组)核对。

## 发送与读取答案

单次命令先[授权默认通道](docs/settings.md#选择默认通道)，刷新另行授权。

`format` 选协议；`provider` 指定供应商，默认与协议同名。先确认有可路由账户且支持所选协议和型号。

采用 [Magpie 绑定](docs/settings.md#授权-magpie-动作)时：

1. 用 `global-jr jr-magpie status` 确认本机服务正在运行。需要刷新账户路由时执行 `system-one models --refresh`，该绑定不调用模型。
2. 若有多个启用账户，用 `global-jr jr-magpie accounts <供应商>` 查询非空别名，填入 `account`。

**确认材料、通道和费用后**，执行 `system-one run request.yaml` 或 `system-one run -`。校验题目和附件后才读取默认通道。发送后报错或取消也可能计费，重试前先核对通道记录。

- 按 `answers.<题目 ID>` 取答案，先区分 `type: refusal` 和正常结果。用 `system-one result choice` 查单题结构，或查[完整结果契约](resources/schemas/result.schema.json)。
- `usage` 中缺失的用量或费用为 `null`。`elapsedMs` 不含 CLI 启动和统计写入时间。
- `details: true` 增加分阶段耗时和请求、响应的紧凑 JSON 字节数。`prepareMs` 含默认通道装配，`transportMs` 含整个发送回调。

## 可选统计

默认不记录。每次发送尝试结束按[设置](docs/settings.md#受信本机设置)和请求至多选一个目标：

1. `metricsDisabled` 为字符串 `1` 时停记，包括回调。可设 `SYSTEM_ONE_METRICS_DISABLED=1`。
2. JR 在 `via` 旁指定 `onAttempt: {$observe: {}}` 时，回调接收[脱敏事件](resources/schemas/attempt.schema.json)，返回值不参与判题。
3. 否则用 `metricsDb` 指定受信本机绝对路径，写入时加载 `@just-run/metrics`，追加到 [SQLite 表](resources/sql/system-one-requests.sql)。

已开启 `details: true` 时，即使未传 `attemptId`，旧严格回调也须接受新增的 `textBytes`、`attachmentBytes`。
未开详情时事件省略[字节字段](#比较输入量)。只要传号，回调就须接受 `attemptId`。

回调拒收等统计故障只告警，不改判题结果、不换目标、不补发。查询和预检不记录。`system-one metrics` 只显示配置，不检测依赖或打开数据库。

统计含 `via`，不含材料、题面、选项、答案、路径或账户。

### 按尝试号核对统计

每次发送前用 `node -p "crypto.randomUUID()"` 生成新的小写 UUID v4。本地保存「号码 → 题单组」，只把号码填入单次文件或 `$system-one` 顶层的 `attemptId`。

格式不符时拒绝发送。号码不交给通道。执行结果仅在开启详情时带号，停记也能返回。

SQLite 首次成功写入时补齐旧表缺列。未测字节、未传的号码及未知用量和费用均为 `NULL`。`request_id` 是独立主键。丢失回执时将事前号码绑定到 `?`：

```sql
SELECT request_id, stage, outcome, text_bytes, attachment_bytes, request_bytes
FROM system_one_requests WHERE attempt_id = ?;
```

每行表示进入过发送阶段，不证明供应商受理或计费。`stage` 区分通道调用（`transport`）、解码（`decode`）和完成（`done`），`outcome` 表示结果。

`attemptId` 不是查重或重试键，同号多行无法唯一归属。JR 取消可能阻止回调。停记、取消或统计故障可能没有记录；旧表迁移前可能报 `no such column: attempt_id` 或缺少计量列。都不能据此补发。

## 在 JR 项目中复用

用完整插件包[挂载命令](examples/system-one-composition.md)。保留 `@just-run/settings`，不用 SQLite 可省略 Metrics。依赖别名为 `system-one` 时：

- `$system-one.match` 沿用 `match` 输入，不接收 `via`。
- `$system-one.check` 检查题目和材料声明，`$system-one.check-media` 还会读取附件。两者只校验 `via` 和 `onAttempt` 绑定，不调用。传 `via` 时返回动作名。
- [`$system-one`](resources/schemas/request.schema.json) 必填 `via`。发送动作接收[编码请求](resources/schemas/transport.schema.json)，负责账户选择、认证和发送，返回含 `answers` 的原始响应或抛错。

检查和发送的 `input` 或其数组元素可引用只读动作，每处只接受一段非空白文字。先试[固定回答和统计回调](examples/system-one-composition.md#换用自己的发送和统计动作)，也可[预览 Magpie 批次](examples/system-one-composition.md#预览-magpie-批次)。**改用真实通道发送可能计费。**
