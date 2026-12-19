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

要校验输入或结果，把路径展开为带 `module` 的对象。在空目录的 `math.mjs` 写 `export const add = ({ a, b }) => a + b;`，同目录的 `jr.yaml` 写：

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

把 `run: {$sum: {a: 7, b: 2}}` 保存为 `sum.yaml`，在该目录运行 `global-jr preview sum.yaml` 检查输入，再用 `global-jr run sum.yaml` 核对首项 `result` 为 `9`。改传 `b: '2'` 会在预览时失败。`resultSchema` 要等函数返回后才能检查。要让别人发现用法，在动作声明里写[输入示例](projects.md#查公开入口)，并说明副作用和失败时的处理方式。

| 配置 | 作用 |
| --- | --- |
| `version` | 动作默认沿用项目版本，源码项目未指定时为 `local`。托管时，源码联调、直接包与发行版的[选版和重载规则](hosting.md#激活项目动作)不同 |
| `slots` | 声明嵌套调用的位置，如 `/media/*/from`，`*` 匹配数组项。槽外的 `$动作名` 按数据传递 |
| `opaque` | 用相对动作输入的 JSON Pointer 数组声明由接收方解释的数据。例如 `opaque: [/request]` 让外层[不展开内层请求的引用与合并](request-syntax.md#引用与合并)。它不声明调用槽，也不免除输入校验 |
| `callbacks` | 由调用方在 `ctx.call` 时提供实参的[回调槽位](#回调参数)，可分别约束实参和返回值 |
| `readOnly` | 标明只读动作，允许 `ctx.get` 取值。只读动作和求键阶段也只能调用只读动作 |
| `schema`、`resultSchema` | 分别校验输入与产出，替换输入时再校验一次。动作与回调都可[复用 Schema](#复用-schema) |
| `uses` | 按[共享池名](request-syntax.md#调度)声明执行开始时的占用；嵌套调用同样生效。分阶段申请或归还见[占用、失败与接续](#占用失败与接续) |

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

同一批次、项名和嵌套路径标识一个调用位置。按原输入和绑定回到同一位置时沿用原调用。不同位置默认分别执行。可选的 `key(input, ctx)` 返回 JSON 查重键，同一运行时按动作绑定、版本和键共享在执行的调用或成功结果。项目内的私有动作与使用方的同名动作按声明区分；托管源码和直接包还区分实际实现修订。不同授权范围应隔离运行时。

要让同一轮内共享、下一轮重新读取，把轮次和影响采样的对象等字段纳入键，见[排序示例](../examples/README.md#两个项目共用一次提交)。每次都要独立释放的[数据借用](../packages/runtime/README.md#读写与借用数据)须分别取得，不能用共享键把两次借用合成一份。

## 回调参数

如果写请求时只知道要调用哪个动作，运行时才有实参，可以用 `callbacks` 按 JSON Pointer 声明回调。路径本身就是槽位。以下片段约定上传动作接收字符串、返回字符串：

```yaml
callbacks:
  /upload: {schema: {type: string}, resultSchema: {type: string}}
```

- **预览**：用 `upload: {$store: {}}` 指定目标。预览检查单键调用表达式、目标绑定和空对象占位。`{}` 不作为实参交给 `store` 校验。回调字段若必填，在调用方的输入 `schema` 中用 `required` 声明。
- **调用**：将原表达式和实参一起传给 `await ctx.call(input.upload, input.image)`。先检查回调的 `schema`，再按目标动作的声明检查实参。实参中新增的嵌套调用按目标的槽位识别，在本次调用所属的项目或托管授权范围内解析。
- **返回**：先检查目标的 `resultSchema`，再检查回调的返回约定。复用同键结果时仍按本次调用方的约定检查。

同一调用位置不能更换实参。例如在同一项里先用 `input.upload` 上传 `"a"`，再用它上传 `"b"`，第二次会因与原位置不一致而失败。要处理多份素材，给每项各放一个回调：[声明 `/media/*/via`](../examples/local.yaml)，在循环中用 `ctx.call(item.via, source)`。这里 `*` 匹配数组下标，`/media/0/via` 和 `/media/1/via` 是两个位置，可以传不同实参。见[双素材请求](../examples/plugin-callbacks.md#给数组中的每项指定回调)。

## 从声明生成帮助和校验规则

在动作的 `module` 旁写 `declaration: {file: ./input.d.ts, export: GenerateInput}`。`file` 相对项目清单，`export` 是输入类型的导出名。`declaration` 与手写 `schema`、`slots`、`callbacks` 互斥。

[声明插件](../plugins/declarations/index.ts)在 `pack` 打包或 `build` 构建公开动作时，从 `.ts` 或 `.d.ts` 生成 `schema`、`slots`、`callbacks` 和 `help`。直接引用作者源码不会触发生成。要验证生成的契约，按[声明示例](../examples/plugin-callbacks.md#从声明构建发行版)接入制品后再查入口和预览请求。要在 mini 命令树或固定组合中内嵌动作，见[构建限制](distribution.md#把固定组合打包成独立入口)。

## 原生命令

连续调用媒体工具时，见[单次与复用 Python 进程](native-processes.md)。

已有 Node 脚本只需保留终端用法时，直接[声明命令入口](projects.md#已有命令)。要在请求里复用外部程序的 JSON 结果，在本地动作声明中用 `native` 指定程序名或路径，见[视频尺寸示例](../examples/README.md#用已有程序检查视频尺寸)的[动作声明](../examples/video-size/tools/jr.yaml)和[调用请求](../examples/video-size/editor/check.yaml)。

程序路径含目录时，相对清单定位。JR 在固定 `args` 后追加请求中的字符串数组，不经过 shell。参数中的路径原样传给程序，子进程沿用调用时的工作目录。

程序成功时，动作把标准输出解析成 JSON；标准错误原样转发。非零退出时，[`NativeExit`](../src/native.ts) 的 `exitCode` 保留退出码，`output` 保留能解析为 JSON 的标准输出。`global-jr run` 以对应状态退出，把该 JSON 写到标准错误。

`native` 只用于本地运行。要[托管](hosting.md#激活项目动作)或[打包](distribution.md#交付可组合的插件包)，用 JS/TS 动作适配外部程序，核对目标环境中的程序版本、路径与结果。若程序随项目提供，像[采集示例](../examples/service/rank/jr.yaml)那样在 `resources` 列出它，按模块所在目录定位。

## 占用、失败与接续

以下额度接口只在受调度的动作执行期间可用，不在求键阶段调用。初始占用写在 `uses`，调整时仍按逻辑池名提交**完整目标用量**，不手动展开[组合资源](request-syntax.md#组合资源)。例如已持有 1 份 CPU，要再用 1 份 GPU，目标写 `{cpu: 1, gpu: 1}`；只写 `{gpu: 1}` 表示同时归还 CPU，`{}` 归还全部。

换算后只检查净增加的池：目标总量不能超过容量，增加量不能超过可用余量。整次获配才替换，被拒保留原占用。只需减少或归还用 `ctx.setUsage`，降额或暂停也可以归还。

| 需要什么 | 调用与结果 |
| --- | --- |
| 有余量就用，否则改方案 | `ctx.setUsage(target)` 同步尝试，不入队。只用本轮能获配的排队项分配后的余量。检查返回值的 `ok`；失败时 `exceeded` 表示超限，`paused` 表示暂停，`reasons` 按 `scope` 区分共享池和批内池 |
| 自己决定何时重试 | 立即尝试未获配时可用 `await ctx.wait()` 等变化通知。它不预留额度，返回后仍须重试；超限时不要循环等归还 |
| 获配后再继续 | `await ctx.requestUsage(target, {id, timeoutMs: 30000})` 与初次派发一起排队。成功返回时已经记账，不要再调一次 `setUsage` |
| 只撤销本票的等待 | `ctx.cancelUsage(id)`，或在申请选项中传独立的 `signal`，事件发生时中止该信号。撤销等待不停止动作，也不归还原占用 |

### 排队与撤销

- **申请编号**：`id` 是同一调度器内唯一、无首尾空白的非空字符串。每次新申请用新号，不要用固定的项名。每张票最多挂一份申请，未决时先撤销或等它结束，再改用量。申请继承原优先级，同级按本次登记顺序竞争；暂时不够整份的余量不为大额申请预留。
- **时限**：省略 `timeoutMs` 不设截止时间；填 0 到 2147483647 的整数毫秒，0 表示立即到期，不是立即尝试。暂停期间继续计时。超时与信号、手动撤销一样返回撤销错误；正在等待的动作可用 `error.cause?.name === "TimeoutError"` 识别计时器超时，重启后不要依赖该原因。
- **判断结果**：排队被拒或撤销时看异常的 `code`：`exceeded` 超限，`deadlock` 新申请导致资源互等，`cancelled` 撤销。参数或编号错误另行抛错。撤销与获配以先提交者为准；`cancelUsage` 返回 `cancelled`、`granted`、`exceeded` 或 `missing`（本票无此记录）。返回 `granted` 时已获配，按实际使用情况归还。
- **托管接续**：新申请可用 `const id = crypto.randomUUID()`。申请前用 `await ctx.save(progress)` 保存编号、目标和业务进度。`resume` 用原编号和目标接回同一申请，沿用已记录的绝对截止时间，不重扣已获配的份额。接续时按需重新绑定事件信号。管理员可[查申请和撤销等待](hosting.md#查额度和等待)。

### 子调用和外部工作

- **等待子调用**：若子调用也需要父调用持有的唯一名额，父调用先用 `ctx.setUsage({})` 让出，再调用子项。其他任务也可能先取得名额。父调用继续使用该资源前须重新申请。
- **报告与保存**：`ctx.report(value)` 替换最近一次公开进度。用 `await ctx.save(progress)` 单独保存非 `null` 的私有接续信息，供 `resume(progress, ctx)` 按原身份续办，原输入在 `ctx.input`。涉及外发时，发送前保存尝试身份和意图。若上游返回任务号，再保存该号码，供接续时查原单。分阶段释放额度见 [Generate 示例](../examples/generate/README.md#按阶段接续)。
- **确认失败**：确认当前调用终止且失败时，把脱敏后的原因传给 `ctx.fail(reason)`，让异常向外传播。保存接续信息后抛普通异常会保留接续机会；子调用的 `fail` 只确认子调用。外部受理不明时保留身份，按[托管恢复规则](hosting.md#保存和恢复)核对。
- **停止**：用 `ctx.signal` 响应停止。共享调用的最后一个等待者离开时才通知它停止。通知发出后仍要等调用结算，不能提前释放收尾所需的占用。可选的 `cancel(progress, ctx)` 处理已保存的外部工作；关闭服务时按接续处理。
- **回收未交付的资源**：准备随结果交出的临时资源（如借用引用）可监听 `ctx.discardSignal`。它只在所属最外层调用未能交付结果时通知。外层捕获子调用错误后正常返回时，仍由插件清理未交出的资源；已经提交的写入不会自动回滚。

## 插件如何报告故障

抛错或调用 `ctx.fail` 不会自动累计依赖故障。要让后续请求遵守[按依赖停发与恢复](hosting.md#按依赖停发与恢复)的规则，插件需主动检查和报告：

1. 为每个依赖选稳定、非空、无首尾空白的非秘密名称。同一运行时按名称共享计数和停发状态。
2. 新外发前用 `await ctx.faults.wait(name, ctx.signal)` 等待放行。异步准备后，紧邻发送前再用 `ctx.faults.stopped(name)` 检查全部所需依赖；若已停发，回到等待步骤。
3. 按回包顺序同步调用 `ctx.faults.observe(name, reason)`，传入[固定原因](../src/model.ts)或用 `null` 打断连续计数。随仓 Generate 已实现[提交分类与图床核验](../examples/generate/references/protocol.md#给提交错误分类)。

在 `createRuntime` 或 `openProject` 返回的本地环境中，用 `jr.faults.inspect()` 查看故障，核实后用 `await jr.faults.restore(name)` 解除停发。托管服务由[管理员恢复](hosting.md#管理员恢复)。

## 嵌入运行时

按 [Node 包说明](../packages/runtime/README.md)安装 `@just-run/runtime`。插件实例由应用[装配和关闭](../packages/runtime/README.md#管理插件实例)。若实例与动作[共用额度](../packages/runtime/README.md#同时限制实例和动作)，实例声明长期占用，动作只声明本次额外用量。

### 在创建环境时选执行方

应用用 `createRuntime` 绑定函数、用 `openProject` 加载受信项目，或用 `connectService` 调用[已授权实例](instances.md#选择与启停)。[导入与连接示例](../packages/runtime/README.md#选择执行环境)可互换，业务函数只接收 `jr`（包根的 `Runtime` 类型），用 `await jr.call(name, input, { signal })` 取 JSON 业务值。

### 纯代码装配与释放

动作对象用 `default` 提供函数，支持 `version`、`key`、`resume`、`cancel` 和[契约字段](#模块与声明) `schema`、`resultSchema`、`readOnly`、`uses`、`slots`、`callbacks`。Schema 直接传对象或布尔值。将下例保存为 `route.mjs`，用 `node route.mjs` 验证回调收到的是字符串 `"hello"`，而非声明目标时的 `{}`：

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
      readOnly: true,
      callbacks: { "/via": { schema: { type: "string" }, resultSchema: { type: "integer" } } },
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
- 各本地环境独立持有绑定、结果和故障状态。返回值隔离，修改不会污染[同键复用](#嵌套调用与复用)的结果。键持续增加时应规划环境寿命。
- 跨动作共享数据时，按消费方[绑定所需操作](../packages/runtime/README.md#读写与借用数据)。动作只返回 JSON；[借用视图与增量读取](../packages/runtime/README.md#选择交接方式)留在同一 JS 环境。应用自行释放句柄、[订阅和计时器](../packages/runtime/README.md#本地事件和计时)。
- 关闭和错误处理见[中断与关闭](../packages/runtime/README.md#中断与关闭)。本地环境不自动落盘；需要跨进程接续时用[托管服务](hosting.md#保存和恢复)，中断后[按原号查回执](hosting.md#根据回执继续)。
