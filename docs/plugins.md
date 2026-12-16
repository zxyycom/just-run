# 绑定插件

请求用 `$实例名` 选择动作。先看[本地项目](projects.md#本地项目)如何把同一个函数用于命令和动作。单独试一个模块可直接使用[本地配置](../examples/local.yaml)；跨客户端运行时由[托管服务](hosting.md#准备与连接)管理实例。

## 项目入口

从 `jr.yaml` 选择要交给调用方的入口。清单中的路径相对清单文件。

| 字段 | 谁能用、怎样取输入 |
| --- | --- |
| `plugins` | 通过别名绑定模块或依赖项目。声明 `exports` 时，这些依赖仅供项目内部使用；省略 `exports` 时，使用方可按别名访问成员，如 `$left.member.mark` |
| `exports.actions` | 公开动作指向函数或组合请求，本地也能适配[原生命令](#原生命令)。调用者传 JSON 值，动作返回业务结果 |
| `exports.cli` | 公开命令可指向处理参数和输出的 JS/TS 入口，或指向 YAML 请求。YAML 命令收到的 `$input` 是命令名之后的字符串数组 |
| `commands`、`devPlugins` | 作者命令映射到请求文件，能额外使用开发依赖。`$input` 提供 `{file, args}`，即项目清单路径和参数数组 |

组合请求用 `{$input: {}}` 读取本次调用的只读输入。例如[读取请求](../examples/mdpeek/reader/read.yaml)把输入交给 `$docs.probe` 的 `source` 槽位。组合中的单个 `run` 返回根动作结果，`tasks` 或 `variants` 返回逐项结果。外层 `jr run` 始终输出结果数组。嵌套和并发调用各自取参，见[项目工作流](../workflows/project.ts)。

在请求中调用组合动作时，内部动作沿用父运行时的额度、只读限制和显式键复用规则，见 [`node workflows/composition.ts`](../workflows/composition.ts)。交付独立制品时，先看[固定组合的适用范围](projects.md#把固定组合打包成独立入口)。

## 模块与声明

`count: ./plugins/count.mjs` 绑定[默认函数](../examples/plugins/count.mjs)，`add: ./math.mjs#add` 只绑定具名函数。普通函数只需接收 `input`，也可用第二个参数 `ctx`；返回 JSON 值或解析到该值的 Promise。需要 `key`、`resume` 或 `cancel` 时，用默认入口并在同一模块导出这些函数。

附加约束写在带 `module` 的对象里。

| 配置 | 作用 |
| --- | --- |
| `version` | 默认取项目版本，未指定时为 `local`。托管注册须显式指定版本。实现、依赖或影响结果的配置变化时换版本 |
| `slots` | 声明嵌套调用的位置，如 `/media/*/from`，`*` 匹配数组项。槽外的 `$实例名` 按数据传递 |
| `callbacks` | 由调用方在 `ctx.call` 时提供实参的[回调槽位](#回调参数)，可分别约束实参和返回值 |
| `readOnly` | 标明只读实例，允许 `ctx.get` 取值。只读实例和求键阶段也只能调用只读动作 |
| `schema`、`resultSchema` | 分别校验输入与产出，替换输入时再校验一次。支持内联 Schema 或相对声明文件的 `.json` 路径 |
| `uses` | 声明执行开始时的占用；嵌套调用同样生效 |

## 嵌套调用与复用

[示例插件](../examples/plugins/video.mjs)用 `await ctx.get(item.from)` 取直接值或读取只读动作，用 `await ctx.call(item.via, source)` 显式执行上传。传入原槽位中的表达式，第二个参数可整体替换该动作的输入。未访问的槽位只预检。

同一批次、项名和嵌套路径标识一个调用位置。按原输入和绑定回到同一位置时沿用原调用。不同位置默认分别执行；可选的 `key(input, ctx)` 返回 JSON 查重键，同一运行时按实例名、版本和键共享在执行的调用或成功结果。不同授权范围应隔离运行时。

## 回调参数

上传器只接收字符串，但写请求时还没有素材。用 `callbacks` 先指定目标，待调用方取到素材再传实参。[安装 jr](projects.md#构建并安装-jr) 后，在新的示例目录中创建 `consumer/`，进入该目录准备以下文件。

`jr.yaml` 中用 `callbacks` 按 JSON Pointer 声明回调，路径本身就是槽位：

```yaml
plugins:
  generate:
    module: ./generate.mjs
    callbacks:
      /upload: {schema: {type: string}, resultSchema: {type: string}}
  store:
    module: ./store.mjs
    schema: {type: string}
```

`generate.mjs` 写 `export default (input, ctx) => ctx.call(input.upload, input.image);`，`store.mjs` 写 `export default value => "offline://" + value;`。把下面一行保存为 `request.yaml`：

```yaml
run: {$generate: {image: frame, upload: {$store: {}}}}
```

1. `jr preview request.yaml` 检查回调表达式、目标绑定和空对象占位。普通 `slots` 会按目标输入规则检查原值；本例的 `store` 只收字符串，在普通槽位传 `{}` 会预检失败。
2. `jr run request.yaml` 返回 `[{"id":"default","result":"offline://frame"}]`。`ctx.call` 传入的实参先通过回调的 `schema`，再满足目标的输入要求。把 `image` 换成数字，预览仍通过，运行会在执行 `store` 前失败。
3. 结果先满足目标的 `resultSchema`，再按调用方的回调返回约定验收。复用同键结果时仍检查本次调用方的要求；未取用的回调不执行。

### 从声明生成帮助和校验规则

沿用[回调示例](#回调参数)，在 `consumer/` 旁新建 `author/`，复制一份 `generate.mjs` 到其中，并写入 `author/input.d.ts`：

```ts
export interface GenerateInput {
  image: string
  /** 上传素材并返回地址。 */
  upload: (source: string) => Promise<string>
}
```

在作者的 `jr.yaml` 中指定导出类型，`file` 相对该清单：

```yaml
name: media
version: 1.0.0
description: 用指定的上传器处理素材
exports:
  actions:
    generate:
      module: ./generate.mjs
      declaration: {file: ./input.d.ts, export: GenerateInput}
```

1. 在 `author/` 用源码执行 `node "<仓库根>/src/cli.ts" build` 和 `node "<仓库根>/src/cli.ts" publish`，将 `<仓库根>` 换成 Just Run 仓库的绝对路径。需要 Bun 和[源码依赖](../README.md#从本仓运行)，默认生成 `author/feed/jr.yaml`。
2. 在 `consumer/jr.yaml` 的 `plugins` 下把整个 `generate` 条目换成 `media: ../author/feed/jr.yaml`，保留 `store`。把原请求里的 `$generate` 改成 `$media.generate`，`image` 用 `frame`。
3. 在 `consumer/` 执行 `jr install`，然后用 `jr plugin info media.generate` 核对 `/upload` 的参数、返回类型和注释。`jr run request.yaml` 的 `result` 仍是 `"offline://frame"`。

[声明插件](../plugins/declarations/index.ts)在构建时从 `.ts` 或 `.d.ts` 生成 `schema`、`slots`、`callbacks` 和 `help`。`declaration` 与手写 `schema`、`slots`、`callbacks` 互斥。无法转换时按导出名和字段路径定位。使用方无需声明源或编译器。复跑：[`node workflows/declarations.ts`](../workflows/declarations.ts)。

## 原生命令

在本地项目动作中用 `native` 指定程序名或路径。含目录的相对程序路径按清单位置解析。固定 `args` 后追加请求传入的字符串数组，不经过 shell。参数中的路径原样传给程序，子进程沿用调用时的工作目录。

程序成功时，动作把标准输出解析成 JSON；标准错误原样转发。非零退出时，[`NativeExit`](../src/native.ts) 的 `exitCode` 保留退出码，`output` 保留能解析为 JSON 的标准输出。`jr run` 以对应状态退出，把该 JSON 写到标准错误。

## 外部工具复跑

从仓库根目录运行。按示例说明准备外部工具，工作流在临时目录使用随仓样例。

| 命令 | 输入与验收 |
| --- | --- |
| [`node workflows/mdpeek.ts "<mdpeek 源码目录>"`](../workflows/mdpeek.ts) | [mdpeek 示例](../examples/mdpeek/README.md)：对照正文、引用、预算和退出码，核对嵌套调用与项目外发现 |
| [`node workflows/native.ts "<decision-records 可执行文件>"`](../workflows/native.ts) | [Decision 示例](../examples/decision/README.md)：对照合成记录、索引来源、空结果、警告和两种非零退出 |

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

程序内跨批共享额度可按[调度工作流](../workflows/scheduled.ts)复用调度器；要同时共享查重和依赖停发状态，复用同一个 [`runtime`](../src/runtime.ts)。用 [`expandRequest`](../src/request.ts) 取出 `tasks` 和 `schedule`，调用 `runtime.run(tasks, batchId, signal, schedule)`。

[调度适配](../src/scheduler.ts)把批内和共享上限映射为不同的具名额度，由 [scheduler-core 子模块](../vendor/scheduler-core)选择可运行的调用并分配额度。Just Run 解释等待原因、驱动插件并保存调用身份。按实际占用判断剩余额度：等待子调用的父调用仍算运行中，但可能已让出名额。

本地 `run` 不自动落盘。`runtime.snapshot()` 只含调用记录，跨重启保存调度与故障状态见[托管快照](hosting.md#保存和恢复)。
