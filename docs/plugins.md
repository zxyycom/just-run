# 绑定插件

一个动作接收一个输入值，返回一个结果。实现可以是[已有函数](request-syntax.md#准备加法动作)、[一份组合请求](#项目入口)，也可以是本地[输出 JSON 的程序](#原生命令)。在 JS/TS 应用中直接调用，见[嵌入运行时](#嵌入运行时)。

## 把哪些选择留给使用方

**第二个项目复用这段逻辑时，会换掉什么？**

例如，两个项目都按同一种协议构造请求、解析响应。把协议转换写成动作，让调用方传入负责发送的回调。独立命令默认走本机网关，测试项目把回调换成返回样本的函数，就可以离线测试同一套协议。

| 使用方要决定什么 | 怎么表达 |
| --- | --- |
| 这次处理哪段文字、选哪个模型 | 传普通参数 |
| 直接给出文字，还是按需从文件读取 | 用[槽位](#嵌套调用与复用)接收值或只读动作，函数用 `ctx.get` 取值 |
| 函数生成请求后，交给谁发送 | 用[回调](#回调参数)约定输入输出，函数用 `ctx.call` 传入运行时生成的请求 |
| 每次都按同一方式组合几个动作 | 把 [YAML 请求导出为一个动作](#项目入口)，或给它配一条命令 |

内部步骤用普通函数调用即可。需要独立复用和维护时，再拆成[单独的项目](projects.md#本地项目)。例如多个协议适配器共用一个网关，连接和账户选择就可以交给网关项目。

试一试：[只改请求里的动作名，切换存储方式](../examples/plugin-callbacks.md#换一个存储动作)。

## 模块与声明

在[项目清单](projects.md#项目清单)的 `exports.actions` 下公开动作，或在 `plugins` 下绑定模块供项目使用。按函数的导出方式选择绑定写法：

- `count: ./plugins/count.mjs` 使用[默认导出](../examples/plugins/count.mjs)。需要 `key`、`resume` 或 `cancel` 时，在同一模块中额外导出这些函数。
- `sum: ./math.mjs#add` 只取具名函数 `add`，不带入模块里的其他钩子。`#` 紧跟路径。一个模块可以按不同名字绑定多个函数。

函数接收 `input`，按需使用第二个参数 `ctx`；返回 JSON 值或解析到该值的 Promise。假设[请求](request-syntax.md#单次调用)写 `run: {$sum: {a: 7, b: 2}}`，那么 `input` 就是 `{a: 7, b: 2}`。具体业务字段由各插件定义，见[离线示例的输入声明](../examples/local.yaml)。

要校验输入或结果，把路径展开为带 `module` 的对象。例如给加法函数补上数字约束：

```yaml
exports:
  actions:
    sum:
      module: ./math.mjs#add
      schema:
        type: object
        required: [a, b]
        properties:
          a: {type: number}
          b: {type: number}
      resultSchema: {type: number}
```

把 `run: {$sum: {a: 7, b: 2}}` 保存为 `sum.yaml`，在受信项目根运行 `global-jr preview sum.yaml` 检查输入。改传 `b: '2'` 会在预览时失败。`resultSchema` 要等函数返回后才能检查。要让别人发现用法，在动作声明里写[输入示例](projects.md#查公开入口)，并说明副作用和失败时的处理方式。

| 配置 | 作用 |
| --- | --- |
| `version` | 动作默认沿用项目版本，源码项目未指定时为 `local`。托管时，源码联调、直接包与发行版的[选版和重载规则](hosting.md#激活项目动作)不同 |
| `slots` | 声明嵌套调用的位置，如 `/media/*/from`，`*` 匹配数组项。槽外的 `$实例名` 按数据传递 |
| `opaque` | 用相对动作输入的 JSON Pointer 数组声明由接收方解释的数据。例如 `opaque: [/request]` 让外层[不展开内层请求的引用与合并](request-syntax.md#引用与合并)。它不声明调用槽，也不免除输入校验 |
| `callbacks` | 由调用方在 `ctx.call` 时提供实参的[回调槽位](#回调参数)，可分别约束实参和返回值 |
| `readOnly` | 标明只读实例，允许 `ctx.get` 取值。只读实例和求键阶段也只能调用只读动作 |
| `schema`、`resultSchema` | 分别校验输入与产出，替换输入时再校验一次。动作与回调都可[复用 Schema](#复用-schema) |
| `uses` | 声明执行开始时的占用；嵌套调用同样生效 |

### 复用 Schema

以加法为例，在清单顶层定义一次输入契约，把上例的整个 `schema` 字段换成 `schema: $/defs/pair`：

```yaml
defs:
  pair:
    type: object
    required: [a, b]
    properties:
      a: {$ref: '#/$defs/number'}
      b: {$ref: '#/$defs/number'}
    $defs:
      number: {type: number}
```

JR 取出整个 `pair` 就停止展开。这里的 `$ref` 由 JSON Schema 解释，起点是 `pair`，不是 `jr.yaml`。契约也可以是项目内的 JSON 或 YAML 文件（`schema: ./pair.json`），或[文件中的一个字段](projects.md#复用声明)。内联、外置和[声明生成](#从声明生成帮助和校验规则)的契约都按同一规则校验。

`resultSchema` 和回调的两份 Schema 用法相同。整份回调约定也可以复用，例如在 `defs` 中写 `send: {schema: $/defs/pair, resultSchema: {type: number}}`，在接收回调的动作中写 `callbacks: {/via: $/defs/send}`。

## 项目入口

要把多步调用作为一个入口复用，可以让 `exports.actions` 或 `exports.cli` 指向一份 [YAML 请求](request-syntax.md)。组合请求用局部只读动作 `$input` 取得调用者的输入：

| 请求文件由谁启动 | `{$input: {}}` 提供的只读值 |
| --- | --- |
| `exports.actions` 声明的动作 | 调用者传来的那个 JSON 值 |
| `exports.cli` 直接指向的 YAML 命令 | 命令名之后的字符串数组 |
| [命令树](../plugins/cli/README.md)中 `call` 指向的 YAML 请求 | 按签名解析的具名对象；[`argv: true`](../plugins/cli/README.md#转交原始参数) 传 `{args: [...]}`，[`input: file`](../plugins/cli/README.md#用文件或标准输入调用动作) 传文件或标准输入中的值 |
| `commands` 声明的作者命令 | `{file, args}`，即项目清单路径和参数数组 |

例如[读取请求](../examples/mdpeek/reader/read.yaml)把 `{$input: {}}` 放在 `$docs.probe` 的 `source` 槽位，由后者用 `ctx.get` 取值。内部名字按声明组合的项目解析，嵌套和并发调用各取自己的输入。

组合中的单个 `run` 返回根动作结果；`tasks` 或 `variants` 返回逐项结果数组。外层 `global-jr run` 仍把组合结果放在对应项的 `result` 中。在请求中调用组合动作时，内部动作沿用父运行时的额度、只读限制和显式键复用规则。交付独立制品时，先看[固定组合的适用范围](distribution.md#把固定组合打包成独立入口)。

## 嵌套调用与复用

请求中已有完整输入时，用 `slots` 声明普通槽位。比如 `slots: [/text]` 且输入 Schema 要求 `text` 为字符串：

- `text: hello` 直接按字符串校验。`text: {$read: note}` 则先检查 `read` 的绑定和输入 `note`，同时检查外层其他字段。未取用时，不求 `read` 的键，也不执行它。
- 函数把原字段传给 `await ctx.get(input.text)`，取得直接值或只读动作的结果。取用时才检查结果能否作为这里的字符串，即使结果来自复用。若用 `propertyNames` 明确限制可选的 `$动作名`，限制的是调用表达式本身。
- 要调用非只读动作，用 `await ctx.call(input.text)`。即使用第二个参数整体替换输入，原输入也要通过预检。只想先选目标、等调用时再传实参，用[回调参数](#回调参数)。

同一批次、项名和嵌套路径标识一个调用位置。按原输入和绑定回到同一位置时沿用原调用。不同位置默认分别执行；可选的 `key(input, ctx)` 返回 JSON 查重键，同一运行时按实例名、版本和键共享在执行的调用或成功结果。托管源码和直接包还会区分本次引用的实际实现，不能只看版本号。不同授权范围应隔离运行时。

新提交号不保证重新取样。要让同一轮内共享、下一轮重新读取，把轮次和影响采样的对象等字段纳入键，见[排序示例](../examples/README.md#两个项目共用一次提交)。

## 回调参数

如果写请求时只知道要调用哪个动作，运行时才有实参，可以用 `callbacks` 按 JSON Pointer 声明回调。路径本身就是槽位。以下片段约定上传动作接收字符串、返回字符串：

```yaml
callbacks:
  /upload: {schema: {type: string}, resultSchema: {type: string}}
```

- **预览**：用 `upload: {$store: {}}` 指定目标。预览检查单键调用表达式、目标绑定和空对象占位。`{}` 不作为实参交给 `store` 校验。回调字段若必填，在调用方的输入 `schema` 中用 `required` 声明。
- **调用**：`await ctx.call(input.upload, input.image)` 必须传入第二个参数。先检查回调的 `schema`，再检查目标动作的输入约束。
- **返回**：先检查目标的 `resultSchema`，再检查回调的返回约定。复用同键结果时仍按本次调用方的约定检查。

同一调用位置不能更换实参。例如在同一项里先用 `input.upload` 上传 `"a"`，再用它上传 `"b"`，第二次会因与原位置不一致而失败。要处理多份素材，给每项各放一个回调：[声明 `/media/*/via`](../examples/local.yaml)，在循环中用 `ctx.call(item.via, source)`。这里 `*` 匹配数组下标，`/media/0/via` 和 `/media/1/via` 是两个位置，可以传不同实参。见[双素材请求](../examples/plugin-callbacks.md#给数组中的每项指定回调)。

## 从声明生成帮助和校验规则

在动作的 `module` 旁写 `declaration: {file: ./input.d.ts, export: GenerateInput}`。`file` 相对项目清单，`export` 是输入类型的导出名。`declaration` 与手写 `schema`、`slots`、`callbacks` 互斥。

[声明插件](../plugins/declarations/index.ts)在 `pack` 打包或 `build` 构建公开动作时，从 `.ts` 或 `.d.ts` 生成 `schema`、`slots`、`callbacks` 和 `help`。直接引用作者源码不会触发生成。要验证生成的契约，按[声明示例](../examples/plugin-callbacks.md#从声明构建发行版)接入制品后再查入口和预览请求。要在 mini 命令树或固定组合中内嵌动作，见[构建限制](distribution.md#把固定组合打包成独立入口)。

## 原生命令

已有 Node 脚本只需保留终端用法时，直接[声明命令入口](projects.md#已有命令)。要在请求里复用外部程序的 JSON 结果，在本地动作声明中用 `native` 指定程序名或路径，见[视频尺寸示例](../examples/README.md#用已有程序检查视频尺寸)的[动作声明](../examples/video-size/tools/jr.yaml)和[调用请求](../examples/video-size/editor/check.yaml)。

程序路径含目录时，相对清单定位。JR 在固定 `args` 后追加请求中的字符串数组，不经过 shell。参数中的路径原样传给程序，子进程沿用调用时的工作目录。

程序成功时，动作把标准输出解析成 JSON；标准错误原样转发。非零退出时，[`NativeExit`](../src/native.ts) 的 `exitCode` 保留退出码，`output` 保留能解析为 JSON 的标准输出。`global-jr run` 以对应状态退出，把该 JSON 写到标准错误。

`native` 只用于本地运行。要[托管](hosting.md#激活项目动作)或[打包](distribution.md#交付可组合的插件包)，用 JS/TS 动作适配外部程序，核对目标环境中的程序版本、路径与结果。若程序随项目提供，像[采集示例](../examples/service/rank/jr.yaml)那样在 `resources` 列出它，按模块所在目录定位。

## 占用、失败与接续

- **调整占用**：受调度的插件用 `ctx.setUsage({cpu: 1})` 提交完整新用量，省略的额度即归还。返回 `ok: false` 时保留原占用，查 `reasons` 或 `paused`，需要等待时 `await ctx.wait()` 后重新申请。分阶段释放额度见 [Generate 示例](../examples/generate/README.md#按阶段接续)。
- **等待子调用**：若子调用也需要父调用持有的唯一名额，父调用先用 `ctx.setUsage({})` 让出，再调用子项。其他任务也可能先取得名额。父调用继续使用该资源前须重新申请。
- **报告与保存**：`ctx.report(value)` 替换最近一次公开进度。用 `await ctx.save(progress)` 单独保存非 `null` 的私有接续信息，供 `resume(progress, ctx)` 按原身份续办，原输入在 `ctx.input`。涉及外发时，发送前保存尝试身份和意图。若上游返回任务号，再保存该号码，供接续时查原单。
- **确认失败**：确认当前调用终止且失败时，把脱敏后的原因传给 `ctx.fail(reason)`，让异常向外传播。保存接续信息后抛普通异常会保留接续机会；子调用的 `fail` 只确认子调用。外部受理不明时保留身份，按[托管恢复规则](hosting.md#保存和恢复)核对。
- **停止**：用 `ctx.signal` 响应停止。共享调用的最后一个等待者离开时才通知它停止。通知发出后仍要等调用结算，不能提前释放收尾所需的占用。可选的 `cancel(progress, ctx)` 处理已保存的外部工作；关闭服务时按接续处理。

## 插件如何报告故障

抛错或调用 `ctx.fail` 不会自动累计依赖故障。要让后续请求遵守[按依赖停发与恢复](hosting.md#按依赖停发与恢复)的规则，插件需主动检查和报告：

1. 为每个依赖选稳定、非空、无首尾空白的非秘密名称。同一运行时按名称共享计数和停发状态。
2. 新外发前用 `await ctx.faults.wait(name, ctx.signal)` 等待放行。异步准备后，紧邻发送前再用 `ctx.faults.stopped(name)` 检查全部所需依赖；若已停发，回到等待步骤。
3. 按回包顺序同步调用 `ctx.faults.observe(name, reason)`，传入[固定原因](../src/model.ts)或用 `null` 打断连续计数。随仓 Generate 已实现[提交分类与图床核验](../examples/generate/references/protocol.md#给提交错误分类)。

在嵌入式运行时中，用 `runtime.faults.inspect()` 查看故障，核实后用 `await runtime.faults.restore(name)` 解除停发。托管服务由[管理员恢复](hosting.md#管理员恢复)。

## 嵌入运行时

Node.js 24.18+ 的应用可直接安装 [`@just-run/runtime` 本地包](../packages/runtime/README.md)，用包内 JS 或 TS 示例验证 `hello` 的长度为 `5`。它与 JR 命令发行版[分别打包](development.md#维护与复跑)。

### 在创建环境时选执行方

业务函数只接收 `jr`（TS 类型为包根的 `Runtime`）。`await jr.call(name, input, { signal })` 返回一个 JSON 业务值，不生成终端文本或批次包装。省略 `signal` 时也可以省略整个选项对象。

| 导入 | 创建方式与边界 |
| --- | --- |
| `import { createRuntime } from "@just-run/runtime/runtime"` | 与根入口相同，不含 YAML 解析器、终端或服务。同步装配普通函数或动作对象 |
| `import { openProject } from "@just-run/runtime/project"` | `await openProject("./jr.yaml")` 打开指定清单，按动作和槽位加载实现。沿用项目别名、依赖与锁，显式选版可传第二个参数 `{ version: "lib@1.0.0" }`。只打开可信项目，不自动安装缺失依赖 |
| `import { connectService } from "@just-run/runtime/service"` | `await connectService({ instance: "default" })` 使用[已授权实例](instances.md#选择与启停)及其启动策略。`await connectService({ connect: "127.0.0.1:7310", tokenEnv: "JR_USER" })` 只连指定地址；HTTPS 须提供 `tokenEnv`。连接失败不改用本地动作 |

### 纯代码装配与释放

动作对象用 `default` 提供函数，支持 `version`、`key`、`resume`、`cancel` 和[契约字段](#模块与声明) `schema`、`resultSchema`、`readOnly`、`uses`、`slots`、`callbacks`。Schema 直接传对象或布尔值。以下例子在运行时把实参传给选中的回调：

```js
import { createRuntime } from "@just-run/runtime";

const jr = createRuntime({
  limits: { cpu: 1 },
  plugins: {
    count: {
      default: text => text.length, readOnly: true, uses: { cpu: 1 },
      schema: { type: "string" }, resultSchema: { type: "integer" },
    },
    route: {
      readOnly: true, callbacks: { "/via": { schema: { type: "string" } } },
      default: ({ via, text }, ctx) => ctx.call(via, text),
    },
  },
});
try {
  console.log(await jr.call("route", { text: "hello", via: { $count: {} } })); // 5
} finally {
  await jr.close();
}
```

- 插件内部用 `ctx.get` 和 `ctx.call`，继承当前调用的只读限制、校验、取消与额度；不要另建环境绕开这些约束。`limits` 在同一环境的调用间共享。
- 同名环境各自持有绑定、结果和故障状态。普通调用每次执行；只有显式 `key` 才跨次共享工作及成功结果。返回值隔离，改动不会污染后续调用。键空间持续增长的应用应规划环境寿命。
- `close()` 可重复调用，立即拒绝新调用。本地等待进行中的工作结算，不强停；需要中止时由调用方触发 `AbortController`，插件须响应 `ctx.signal`。应用自有的句柄和模块级资源仍由应用释放。本地不自动落盘，需要跨进程接续时用[托管服务](hosting.md#保存和恢复)。
- 进程内的[事件订阅和计时器](../packages/runtime/README.md#本地事件和计时)由应用独立释放。客户端退出后仍要生效时，改用[服务订阅](attachments.md#订阅和上报)。

### 中断后先查原单

服务调用可在选项中指定 `id`，否则在发送前生成。只需受理回执时用 `await jr.submit("count", "hello", { id: "check-1" })`。要取当前回执用 `await jr.query("check-1")`；它不等待终态。收到 `done` 后取 `items[0].result`。

服务调用抛出的 `ServiceError`（从 `/service` 导入）保留 `target`、`instance`、`id`、`action`、`stage` 和 `status`。提交响应不明为 `unknown`，等待中断为 `interrupted`，本方关闭为 `closed`，请求被拒为 `rejected`。已受理的 `paused`、`failed`、`cancelled`、`unconfirmed` 按[回执处置](hosting.md#根据回执继续)。中止等待和关闭连接都不会停止服务端任务。保留原连接参数，重新连接原服务后查同一个提交号；不要把断线当成未受理，也不要换号重发。

完整安装与行为验证见[开发与复跑说明](development.md#维护与复跑)。
