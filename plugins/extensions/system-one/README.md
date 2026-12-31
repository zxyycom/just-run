# System One 决策请求

用一份材料回答一道或多道题，按题目 ID 取回答案。需要 Node.js 24.18+。已有命令时先试一次离线检查：

```powershell
system-one examples locate | system-one -
```

预期返回 `mode: check`。下文用已链接的短命令 `system-one`，其他入口按制品替换：

- **独立命令**：用 `node /path/to/system-one.mjs`，保留制品目录的相对布局。实际发送前先[选择默认通道](docs/settings.md#选择默认通道)。
- **已全局接入的包**：用 `global-jr system-one`；需要短命令时另执行 `global-jr link system-one`。
- **项目内复用**：用插件包[挂载命令树或组合动作](#在-jr-项目中复用)，按用法选择可选依赖。
- **Node 离线检查**：直接[导入 inspect](#在-node-中离线检查)，不需要 JR 或 Settings。

## 选模型和协议

只查一项能力或比较评测时，用 `models` 和 `benchmarks`。已有材料和题目时，直接[按整份请求匹配](#按整份请求匹配)。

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

默认不需要快照。没有参数记录时，`gateways` 中对应协议的值为 `null`，`match` 仍返回路线，`contextTokens` 为 `null`。此时指定 `--context` 或 `filter.context` 会排除该路线。

要按窗口筛选，将 `SYSTEM_ONE_MODELS_SNAPSHOT` 设为受信本机 JSON 文件的绝对路径。试用时指向[合成快照](examples/model-snapshot.json)，其中的数值只用于演示。

运行 `system-one models baseten/bison-1 --context 38`，应只剩 `openrouter`，输入价为 `null`。不加筛选时，两条路线都显示，`vercel` 的显式零价保留。

- `contextTokens` 是正整数；`inputUsdPerMillionTokens` 是每百万输入 token 的美元价，须为非负有限数。字段省略或填 `null` 均表示未知。快照不能增加型号、协议或改变题型能力。
- `models` 先按本地能力和协议筛选。有候选时，型号详情和带 `--context` 的列表才读取参数快照。`match` 读取快照以显示窗口。读取时路径、JSON 或参数无效会报错。
- 评测另用 `SYSTEM_ONE_AA_SNAPSHOT` 指定受信 AA 快照的绝对路径，见[合成样本](examples/benchmark.json)。未配置时，`benchmarks` 列表为空，`aaDecisionIndex` 为 `null`。

两类快照都不会自动下载。自己的快照放在项目和分发包之外。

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

[单次文件](examples/single.yaml)必填 `format`、`model`、`input` 和 `questions`。用 `system-one schema` 查完整契约。命令从调用目录读取文件，或用 `-` 读取标准输入。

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

普通检查只核对声明，无需通道。`account` 可填非空别名（英文字母、数字、下划线或连字符），由发送通道判断可用性。

返回的 `capability: registered` 表示本地已有适配；`unverified` 仅开放纯文本判断、单选和评分。按需在输入顶层设置：

- `strict: true`：检查和发送都要求已登记的型号与协议组合。
- `details: true`：按题目 ID 返回 `questionPlan`，显示原生、候选单选或逐项判断的展开方式。候选定位的 `none` 计入候选数，逐项判断时只作排除条件。
- `attemptId`：用发送前保存的随机号[逐笔核对统计](#按尝试号核对统计)。可用 `system-one schema` 确认当前版本是否支持。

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

`inspect` 同步检查请求对象，无效输入会抛错。含附件时只检查声明，返回 `requestBytes: null`；要核对文件内容用 `check-media`。

### 检查附件与固定版本

在 `input` 数组中写 `{file: parcel.png}`，用 [`mediaRoot`](docs/settings.md#受信本机设置) 或 `SYSTEM_ONE_MEDIA_ROOT` 指定素材目录的绝对路径。含附件时普通检查返回 `requestBytes: null`。

`check-media` 读取附件，检查路径、文件头和合计 64 MiB 上限，返回附件总字节数和编码后的 JSON 正文字节数。它不发送材料，也不解码媒体。执行时会重新读取和检查。

默认读取执行时的文件。排队或重试要固定版本，在素材目录运行 `(Get-FileHash -Algorithm SHA256 -LiteralPath .\parcel.png).Hash`，把结果作为字符串写入附件的 `sha256`。

普通检查和 `match` 只校验摘要格式。`check-media` 和 `run` 分别核对读到的原始字节；任一附件不符，整份请求在发送前停止。

## 发送与读取答案

单次命令先[授权并选择通道](docs/settings.md#选择默认通道)。发送用 `via`，刷新用 `refresh`。素材、快照和统计路径见[受信本机设置](docs/settings.md#受信本机设置)。

`format` 选择协议；`provider` 指定供应商，默认与协议同名。发送前确认供应商有可路由账户，且支持所选协议和型号。

采用 [Magpie 绑定](docs/settings.md#授权-magpie-动作)时：

1. 用 `global-jr jr-magpie status` 确认本机服务正在运行。需要刷新账户路由时执行 `system-one models --refresh`，该绑定不调用模型。
2. 若有多个启用账户，用 `global-jr jr-magpie accounts <供应商>` 查询非空别名，填入 `account`。

**确认材料、通道和费用后**，执行 `system-one run request.yaml` 或 `system-one run -`。命令先校验题目和附件，再读取默认通道并发送。发送后即使报错或取消也可能计费，重试前应先核对通道记录。

- 按 `answers.<题目 ID>` 取答案，先区分 `type: refusal` 和正常结果。用 `system-one result choice` 查单题结构，或查[完整结果契约](resources/schemas/result.schema.json)。
- `usage` 中缺失的用量或费用为 `null`。`elapsedMs` 不含 CLI 启动和统计写入时间。
- `details: true` 增加分阶段耗时和紧凑 JSON 的 UTF-8 字节数。`prepareMs` 包含默认通道装配时间，`transportMs` 包含整个发送回调。字节数包含附件编码，不能直接换算成线路流量。

## 可选统计

默认不记录。请求进入发送阶段后，每次尝试结束至多通知一个目标，按[生效设置](docs/settings.md#受信本机设置)和请求依次选择：

1. `metricsDisabled` 为字符串 `1` 时暂停所有统计，包括显式回调。可用 `SYSTEM_ONE_METRICS_DISABLED=1` 临时停记。
2. JR 项目可在 `via` 旁指定 `onAttempt: {$observe: {}}`。动作接收[脱敏统计](resources/schemas/attempt.schema.json)，返回值不参与判题。
3. 未指定动作时，用 `metricsDb` 指定受信的本机绝对路径，启用 SQLite 记录。写入时加载 `@just-run/metrics`，向 [system_one_requests](resources/sql/system-one-requests.sql) 追加一行。

`system-one metrics` 只显示本机配置，不检测依赖或打开数据库。查询和预检都不触发统计。观察动作失败、缺少可选包或写库失败只提示，不改判题结果、不换目标、不补发。

记录包含路由、题型、计数、耗时、用量、结果状态和可选的尝试号，不含材料、题目、答案或账户。按 `via` 区分真实和模拟通道。缺失费用和用量为 SQL `NULL`，字节数仅在 `details: true` 时采集。

### 按尝试号核对统计

每次发送前用 `node -p "crypto.randomUUID()"` 生成新的小写 UUID v4。业务对应关系保存在本地，只把随机号填入单次文件或 `$system-one` 的顶层 `attemptId`。

- **发送与结果**：格式不符会在发送前拒绝。尝试号不交给发送通道，仅在 `details: true` 时原样返回，停记也能返回。
- **统计回调**：仅传号时，`onAttempt` 事件带有 `attemptId`，无需开启 `details`。若回调拒绝额外字段，先按[统计契约](resources/schemas/attempt.schema.json)升级再传号。JR 取消可能阻止回调执行。
- **SQLite**：首次写入旧表时补列，旧行和未传号的行均为 `NULL`。`request_id` 仍是独立的行主键。丢失回执时，将保存的号码绑定到下方的 `?` 查询。

```sql
SELECT request_id, stage, outcome FROM system_one_requests WHERE attempt_id = ?;
```

每行表示进入过发送阶段，不证明供应商已受理或计费。`stage` 区分通道调用（`transport`）、解码（`decode`）和完成（`done`），`outcome` 表示结果。
`attemptId` 不是查重或重试键。同号多行无法唯一归属。停记、取消或统计失败都可能没有记录，查不到不等于未发送，不能据此补发。

## 在 JR 项目中复用

准备 pnpm 11.9.0 和 tar，在有 `jr.yaml` 和 `package.json` 的消费项目根目录运行 `global-jr add ./system-one.tgz --in .`。

保留随 JR 提供的 `@just-run/settings`。不用 SQLite 时，可在 `pnpm-workspace.yaml` 的 `ignoredOptionalDependencies` 中列入 `@just-run/metrics`。

自行绑定发送动作，无需配置单次命令的 `via` 或 `refresh`。以 `system-one` 为依赖别名：

- 本地用 `global-jr exec --in . --from system-one -- system-one models`。给下游用时挂载 `system-one#cli/system-one`。
- `$system-one.match` 沿用 [`match`](#按整份请求匹配) 输入，不接收 `via`。
- 检查和发送的 `input` 或其数组元素可引用只读动作，每处只接受一段非空白文字。
- `$system-one.check` 只检查[题目和材料声明](#检查单次输入)，`$system-one.check-media` 还会[读取附件](#检查附件与固定版本)。
  两者只校验 `via` 和 `onAttempt` 绑定，不调用。传 `via: {$probe: {}}` 返回 `via: "$probe"`，省略则不返回该字段。
- `$system-one` [请求](resources/schemas/request.schema.json)必填 `via`，示例中的 `$send` 换成项目绑定的发送动作。先核对[费用与重试风险](#发送与读取答案)。可用 `onAttempt` 指定[统计动作](#可选统计)。

自定义发送动作接收[已编码请求](resources/schemas/transport.schema.json)，负责账户选择、认证和发送，返回含 `answers` 的原始响应或抛错。

挂载、模拟发送和统计见 `examples/system-one-composition.md`（仅完整插件包和源码）。

试跑固定回答：

- **插件包或已准备依赖的源码**：进入 [examples/offline](examples/offline/jr.yaml)，该项目通过 `../../jr.yaml` 引用插件清单。
- **独立命令**：随附的示例没有插件根清单。另在已绑定 `system-one` 的 JR 项目根目录放入 [request.yaml](examples/offline/request.yaml) 和 [transport.mjs](examples/offline/transport.mjs)，在 `plugins` 中加入 `offline: ./transport.mjs`。

隔离 JR 设置，设 `SYSTEM_ONE_METRICS_DISABLED=1`，在所选项目中执行 `global-jr run request.yaml`，应得到 `answers.arrived` 的布尔题答案。

### 预览 Magpie 批次

[模型对比](examples/compare-models.yaml)、[文本批次](examples/text-batch.yaml)和[媒体批次](examples/media.yaml)使用 `$magpie.native`。
在已绑定 `system-one` 和 `magpie` 的项目根目录，用 `global-jr preview --in . <批次文件>` 查看输入和任务。**改用 `run` 会发送材料，可能计费。**
