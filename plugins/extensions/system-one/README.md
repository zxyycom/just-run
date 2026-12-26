# System One 决策请求

用一份材料回答一道或多道题，按题目 ID 取回答案。需要 Node.js 24.18+。已有命令时先试一次离线检查：

```powershell
system-one examples locate | system-one -
```

返回 `mode: check` 即可确认命令能处理单次输入。下文用 `system-one` 表示已链接的短命令；使用其他入口时按手里的制品替换：

- **独立命令**：用 `node /path/to/system-one.mjs`，保留制品目录的相对布局。实际发送前先[选择默认通道](#选择默认通道)。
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

- `models` 查[本地适配目录](resources/models.json)。协议、模态或题型拼错时提示可选值；合法筛选没有匹配时返回 `models: []`。筛选字段见[筛选契约](resources/schemas/models.schema.json)。
- `--context` 要求网关窗口至少容纳指定 token 数，未知窗口不匹配。列表与型号详情都只返回满足条件的网关。
- `--native` 查原生实现；`--question choice` 查单选，`multiChoice` 查多选。搭配 `locate` 时，`--input` 指定位目标。能判断图片内容的模型未必能框选。
- 内置目录标识已适配的协议和能力，不提供供应商报价、窗口或评测数据，也不保证账户能用该型号。型号详情的 `gateways` 列出各协议的本机参数，`aaDecisionIndex` 给出可选的评测综合分。
- `benchmarks` 列出评测体系，`benchmarks aa` 查汇总，加型号查分项和权重。返回值中，`metrics` 解释计分口径，`tasks` 对照能力分和实际表现。`adapted: false` 表示仅供比较。

### 用本机快照补充窗口、价格和评测

默认不需要快照。没有参数记录时，`gateways` 中对应协议的值为 `null`，`match` 仍返回路线，`contextTokens` 为 `null`。此时指定 `--context` 或 `filter.context` 会排除该路线。

要按窗口筛选，将 `SYSTEM_ONE_MODELS_SNAPSHOT` 设为受信本机 JSON 文件的绝对路径。试用时指向[合成快照](examples/model-snapshot.json)，其中的数值只用于演示。

运行 `system-one models baseten/bison-1 --context 38`，应只剩 `openrouter`，输入价为 `null`。不加筛选时，两条路线都显示，`vercel` 的显式零价保留。

- `contextTokens` 是正整数；`inputUsdPerMillionTokens` 是每百万输入 token 的美元价，须为非负有限数。字段省略或填 `null` 均表示未知。快照不能增加型号、协议或改变题型能力。
- `models` 先按本地能力和协议筛选。有候选时，型号详情和带 `--context` 的列表才读取参数快照；没有候选时，即使指定窗口也不读取。`match` 会读取参数快照以显示窗口。读取时路径、JSON 或参数无效会报错。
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

用 `system-one schema match` 查完整契约。匹配只看本地目录和材料声明，不读附件、不验证账户。选定路线后去掉 `filter`，填好 `model` 和 `format` 再检查。

## 检查单次输入

[单次文件](examples/single.yaml)必填 `format`、`model`、`input` 和 `questions`。用 `system-one schema` 查完整契约。命令从调用目录读取文件，或用 `-` 读取标准输入。

限一份 UTF-8 JSON 或 YAML，最多 1 MiB，使用唯一字符串键，不含标签、锚点或别名。要用 `via` 或 `onAttempt`，改用[JR 请求](#在-jr-项目中复用)。

| 任务 | 入口与判断 |
| --- | --- |
| 选择一项或多项 | `system-one schema choice`。默认单选，`limit` 指定上限。原生能力优先；显式指定 `fallback: boolean` 才允许逐项判断 |
| 定位文本或媒体 | `system-one schema locate`。原文偏移按 UTF-16 计；[JR 媒体批次](examples/media.yaml)演示图片框选和音视频候选秒区间 |
| 判断、评分、提取、估计或预测 | `system-one examples <题型>` 生成单次输入；`system-one --help` 列出题型 |

```powershell
system-one request.yaml
system-one check-media request.yaml
```

普通检查只核对声明，不需要发送通道。`account` 可填由英文字母、数字、下划线和连字符组成的非空别名；账户是否可用由实际发送通道判断。

返回的 `capability: registered` 表示本地已有适配；`unverified` 仅开放纯文本判断、单选和评分。按需在输入顶层设置：

- `strict: true`：检查和发送都要求已登记的型号与协议组合。
- `details: true`：按题目 ID 返回 `questionPlan`，显示原生、候选单选或逐项判断的展开方式。候选定位的 `none` 计入候选数，逐项判断时只作排除条件。

### 在 Node 中离线检查

只用检查函数时，在消费项目中安装由 `global-jr pack` 生成的插件包，独立命令不提供这个模块。不需要 `jr.yaml`、设置文件或发送通道。

例如在 `pnpm-workspace.yaml` 中省略两个可选包：

```yaml
ignoredOptionalDependencies: ["@just-run/settings", "@just-run/metrics"]
```

执行 `pnpm add ./system-one.tgz`。将以下内容保存为 `check.mjs`，运行 `node check.mjs`：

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

`inspect` 同步检查已解析的请求对象，不解析文件或执行动作。无效输入会抛错。附件只检查声明，返回 `requestBytes: null`；要核对文件内容用 `check-media`。

### 检查附件与固定版本

在 `input` 数组中写 `{file: parcel.png}`，将 `SYSTEM_ONE_MEDIA_ROOT` 设为素材目录的绝对路径。含附件时普通检查的 `requestBytes` 为 `null`。

`check-media` 读取附件，检查路径、文件头和合计 64 MiB 上限，返回附件总字节数和编码后的 JSON 正文字节数。它不发送材料，也不解码媒体。执行时会重新读取和检查。

默认使用执行时的文件内容。排队或重试时若要固定版本，在素材目录运行 `(Get-FileHash -Algorithm SHA256 -LiteralPath .\parcel.png).Hash`，把结果作为字符串写入该附件的 `sha256` 字段。

普通检查和 `match` 只校验摘要格式。`check-media` 和 `run` 分别核对读到的原始字节；任一附件不符，整份请求在发送前停止。

## 选择默认通道

单次命令的 `run` 读取 `via`，`models --refresh` 读取 `refresh`。分别配置要用的功能；离线查询和检查不需要这两个绑定。JR 请求则[显式传入发送通道](#在-jr-项目中复用)。

以 Magpie 为例，准备完整 JR、pnpm 11.9.0、tar 和 Magpie 插件包。即使用独立 System One 命令，也要将动作接入其进程使用的全局 JR 项目（绝对路径 `JR_HOME`，默认 `~/.jr`）：

```powershell
global-jr add ./magpie.tgz
global-jr deps magpie
```

确认全局项目绑定了 `magpie`，返回的 `entries` 中有它公开的动作 `native` 和 `refresh`。全局项目无需再导出这两个动作。

如果安装时用了其他别名，相应修改下面的动作名。只在消费项目安装 Magpie 时，单次命令找不到这些全局动作。

将需要的授权条目合并到用户文件 `~/.config/jr/settings/.providers.yaml` 的 `providers` 映射：

```yaml
providers:
  send:
    use: action
    with: {action: magpie.native}
    allow: [{plugin: '@just-run/system-one', profile: default, field: via}]
  update:
    use: action
    with: {action: magpie.refresh}
    allow: [{plugin: '@just-run/system-one', profile: default, field: refresh}]
```

在 `~/.config/jr/settings/@just-run/system-one/settings.yaml` 中选择绑定名：

```yaml
via: send
refresh: update
```

也可用受信的全局动作选择绑定。例如全局项目的 `chooseChannel` 动作返回字符串 `send` 时，把上面的 `via: send` 换成 `via: {$chooseChannel: {}}`。返回值是授权表里的绑定名，不能直接指定发送动作。

普通检查和模型列表不需要这两个绑定。`run` 在题目和附件检查通过后才选通道；只有显式 `models --refresh` 才选刷新动作。两者分别核对授权后调用。

- **发送**：动作名会写入结果的 `via`，名称本身不能含空白或 `$`。动作接收[已编码请求](resources/schemas/transport.schema.json)，返回[含 answers 的响应](resources/schemas/transport-result.schema.json)。
- **刷新**：动作接收 `{}`，结果放在 `models --refresh` 输出的 `refresh` 字段中。

## 发送与读取答案

`format` 选择协议；`provider` 指定供应商，默认与协议同名。采用上例的 Magpie 时，先用 `global-jr jr-magpie status` 确认本机服务正在运行。`system-one models --refresh` 调用本机 Magpie 刷新账户路由，不调用模型。

发送前确认供应商有可路由账户，且支持所选协议和型号。若有多个启用账户，用 `global-jr jr-magpie accounts <供应商>` 查询非空别名，填入 `account`。

**确认材料、通道和费用后**，执行 `system-one run request.yaml` 或 `system-one run -`。命令先校验题目和附件，再读取默认通道并发送。发送后即使报错或取消也可能计费，重试前应先核对通道记录。

- 按 `answers.<题目 ID>` 取答案，先区分 `type: refusal` 和正常结果。用 `system-one result choice` 查单题结构，或查[完整结果契约](resources/schemas/result.schema.json)。
- `usage` 中缺失的用量或费用为 `null`。`elapsedMs` 不含 CLI 启动和统计写入时间。
- `details: true` 增加分阶段耗时和紧凑 JSON 的 UTF-8 字节数。`prepareMs` 包含默认通道装配时间，`transportMs` 包含整个发送回调。字节数包含附件编码，不能直接换算成线路流量。

## 可选统计

默认不记录。请求进入发送阶段后，每次尝试结束至多通知一个目标，按以下顺序选择：

1. `SYSTEM_ONE_METRICS_DISABLED=1` 暂停所有统计。
2. JR 项目可在 `via` 旁指定 `onAttempt: {$observe: {}}`。动作接收[脱敏统计](resources/schemas/attempt.schema.json)，返回值不参与判题。
3. 未指定动作时，将 `SYSTEM_ONE_METRICS_DB` 设为受信的本机绝对路径即可启用 SQLite 记录。写入时加载 `@just-run/metrics`，向 [system_one_requests](resources/sql/system-one-requests.sql) 追加一行。

`system-one metrics` 只显示本机配置，不检测依赖或打开数据库。查询和预检都不触发统计。观察动作失败、缺少可选包或写库失败只提示，不改判题结果、不换目标、不补发。

记录只含路由、题型、计数、耗时、用量和结果状态。按 `via` 区分真实和模拟通道，行数不等于计费次数。缺失费用和用量为 SQL `NULL`，字节数仅在 `details: true` 时采集。

## 在 JR 项目中复用

准备 pnpm 11.9.0 和 tar，在有 `jr.yaml` 和 `package.json` 的消费项目根目录运行 `global-jr add ./system-one.tgz --in .`。

保留随 JR 提供的 `@just-run/settings`。不用 SQLite 时，可在 `pnpm-workspace.yaml` 的 `ignoredOptionalDependencies` 中列入 `@just-run/metrics`。

自行绑定发送动作，无需配置单次命令的 `via` 或 `refresh`。以 `system-one` 为依赖别名：

- 在本项目运行命令用 `global-jr exec --in . --from system-one -- system-one models`。要给下游提供这棵命令树，再用 `system-one#cli/system-one` 挂载。
- `$system-one.match` 接收与 `match` 相同的数据，不接收 `via`。
- `$system-one.check` 和 `$system-one.check-media` 可省略 `via`，结果不含 `via`。传入的 `via` 和 `onAttempt` 只校验绑定，不调用。
- `$system-one` 执行[请求](resources/schemas/request.schema.json)时必须指定 `via`。生成的 JR 示例需将 `$send` 替换为项目绑定的发送动作。

自定义发送动作接收[已编码请求](resources/schemas/transport.schema.json)，负责账户选择、认证和发送，返回含 `answers` 的原始响应或抛错。

完整插件包和源码的 `examples/system-one-composition.md` 演示挂载命令、合成发送和统计。该示例不在独立命令的随版资源中。

试跑固定回答时，按手里的文件选择工作目录：

- **插件包或已准备依赖的源码**：进入 [examples/offline](examples/offline/jr.yaml)，该项目通过 `../../jr.yaml` 引用插件清单。
- **独立命令**：随附的示例没有插件根清单。另在已绑定 `system-one` 的 JR 项目根目录放入 [request.yaml](examples/offline/request.yaml) 和 [transport.mjs](examples/offline/transport.mjs)，在 `plugins` 中加入 `offline: ./transport.mjs`。

隔离 JR 设置，设 `SYSTEM_ONE_METRICS_DISABLED=1`，在所选项目中执行 `global-jr run request.yaml`，应得到 `answers.arrived` 的布尔题答案。

### 预览 Magpie 批次

[模型对比](examples/compare-models.yaml)、[文本批次](examples/text-batch.yaml)和[媒体批次](examples/media.yaml)使用 `$magpie.native`。完整插件包或源码的组合示例包含预览步骤。预览含材料但不发送；改用 `run` 会发送材料，可能计费。

## 受信本机设置

命令和 JR 动作读取同一份 Settings 声明。环境变量（含空值）覆盖用户层，用户层覆盖全局层。素材、快照和统计路径由受信宿主选定，项目目录层无权覆盖。

下列字段可以直接填字符串，也可以像[选择默认通道](#选择默认通道)那样写单个动作。只用受信的全局项目和设置文件：命中字段时会执行本地代码。同层字段优先于 `settings.jr/*.yaml` 中的整份请求；后者仍可一次提供多个字段。

每次命令或 JR 动作按阶段读取所需字段。默认的 `load: first` 只在本次操作内复用同一份请求首次成功的结果；`load: each` 则在每次需要该请求时重新执行。

例如，`models baseten/bison-1 --refresh` 先读 `modelsSnapshot` 再选 `refresh`。两者由同一份 `first` 请求提供时，只取值一次。

`run` 只在读取附件时需要 `mediaRoot`，尝试发送后才选择统计目标。停记或已指定 `onAttempt` 时，不为发送读取 `metricsDb`；显式查询 `metrics` 仍会读取统计库路径。

| 字段 | 环境变量 | 用途 |
| --- | --- | --- |
| `via` | — | [默认发送通道](#选择默认通道)的绑定名 |
| `refresh` | — | 刷新动作的绑定名 |
| `mediaRoot` | `SYSTEM_ONE_MEDIA_ROOT` | 素材目录绝对路径 |
| `modelsSnapshot` | `SYSTEM_ONE_MODELS_SNAPSHOT` | 模型参数快照绝对路径 |
| `aaSnapshot` | `SYSTEM_ONE_AA_SNAPSHOT` | AA 快照绝对路径 |
| `metricsDb` | `SYSTEM_ONE_METRICS_DB` | SQLite 统计库绝对路径 |
| `metricsDisabled` | `SYSTEM_ONE_METRICS_DISABLED` | 字符串 `1` 暂停统计，其他值不暂停 |

例如，在已接入 System One 的项目根设置素材目录，再核对来源：

```powershell
global-jr settings set system-one mediaRoot /absolute/media --scope user --in .
global-jr settings explain system-one --in .
```
