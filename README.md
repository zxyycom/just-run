# Just Run

把重复请求写成一份公共输入和几处差异。先用 `preview` 看每项的动作、输入和来源，再选执行方式：当前进程取结果用 `run`；跨客户端共享额度、离开终端后继续或重启接续，用 [`submit` 托管](docs/hosting.md)。

## 运行三镜头示例

在 Just Run 仓库根目录使用 Node.js 24.18+ 和 pnpm。以下[本地配置](examples/local.yaml)只加载随仓的模拟插件。**预览也会加载 JS 模块**，请只用受信配置，模块顶层只做定义。

```powershell
pnpm install --frozen-lockfile
node src/cli.ts preview --config examples/local.yaml examples/shots.yaml
node src/cli.ts run --config examples/local.yaml examples/shots.yaml
```

[请求](examples/shots.yaml)把参考图、画幅和 5 秒时长写在 `run`，只在 `pull-back` 中改为 10 秒。预览输出三项，按 `id` 核对 `action` 和 `input`。例如，第三项的 `sources["/duration"]` 指向原文 `/variants/pull-back/duration`。预览检查绑定和输入，不运行插件的 `key` 或默认函数。运行成功返回 `[{id, result}, …]`，本例用合成任务号和素材地址。

需要试跑实际的上传、提交和取件流程，见 [Generate 回环示例](examples/generate/README.md)。

## 写请求

请求和配置都可用 YAML 或 JSON。快捷命令 `node src/cli.ts run --config examples/local.yaml count hello` 等价于 `run: {$count: hello}`，末尾参数按字符串传入，结果为 `[{"id":"default","result":5}]`。

| 目标 | 请求写法 |
| --- | --- |
| 单次调用 | `run` 下只写一个 `$实例名: 输入`，项名为 `default` |
| 同一动作多组输入 | 在 `run` 同级写非空对象 `variants`，每个名字对应一份输入差异。模板与差异都用对象，模板本身不执行 |
| 逐项指定动作 | 用非空数组 `tasks` 取代 `run` 和 `variants`，每项都有 `id` 和 `run` |

项名区分大小写，须非空、无首尾空白、组内唯一。动作输入里的 `id` 仍是业务参数。同组书写不规定执行顺序，也不自动共享结果。

```yaml
defs:
  text: hello
tasks:
  - id: first
    run: {$count: {$ref: '#/defs/text'}}
  - id: second
    run: {$count: 'world!'}
```

`$ref` 按文档内 JSON Pointer 取声明。`$merge` 接收非空数组，从左到右递归合并普通对象；数组、标量和调用表达式整体替换，`null` 是值。每个变体按同样的规则独立覆盖模板。`$ref` 和 `$merge` 必须各自独占一个对象。

## 在当前进程调度

调度使用 `vendor/scheduler-core` 子模块。首次检出后运行 `git submodule update --init --recursive`。用以下示例在当前进程执行一批请求：

```powershell
node src/cli.ts run --config examples/managed.yaml examples/batch.yaml
```

[配置](examples/managed.yaml)的 `limits` 提供两份 `cpu`，`count` 每次按 `uses` 占一份。[请求](examples/batch.yaml)在 `tasks` 同级写 `schedule.limits`，把本批限制为一份。两项依次取得名额，结果分别为 5 和 6。上限可为零，占用量须为正整数；额度名须已在共享配置中定义。`schedule.priority` 默认为 0，值越大越先从可派发项中选取，不抢占运行项。

两次 `run` 各管各的额度。程序内要共享额度，按[调度工作流](workflows/scheduled.ts)复用调度器。读取请求时用 [`expandRequest`](src/request.ts) 同时取出 `tasks` 和 `schedule`，将后者传给 `runtime.run(tasks, batchId, signal, schedule)`。

## 绑定插件

在 `plugins` 下用 `count: ./plugins/count.mjs` 把实例名绑定到[普通函数](examples/plugins/count.mjs)。需要附加约束时，改用带 `module` 的对象；模块和 Schema 路径相对配置文件。`default(input, ctx)` 返回 JSON 值或解析到该值的 Promise。普通函数可以只接收 `input`。

| 配置 | 作用 |
| --- | --- |
| `version` | 绑定版本，默认 `local`。实现、依赖或影响结果的配置变化时换版本 |
| `slots` | 声明嵌套调用的位置，如 `/media/*/from`，`*` 匹配数组项。槽外的 `$实例名` 按数据传递 |
| `readOnly` | 标明只读实例，允许 `ctx.get` 取值。只读实例和求键阶段也只能调用只读动作 |
| `schema`、`resultSchema` | 分别校验声明输入与产出。替换输入时再校验一次。可用内联 Schema 或 `.json` 路径 |
| `uses` | 声明执行开始时的占用；嵌套调用同样生效 |

[示例插件](examples/plugins/video.mjs)用 `await ctx.get(item.from)` 取直接值或读取只读动作，用 `await ctx.call(item.via, source)` 显式执行上传。传入原槽位中的表达式，第二个参数可整体替换该动作的输入。未访问的槽位只预检。

同一批次、项名和嵌套路径再次取值时沿用原调用。不同位置默认分别执行；可选的 `key(input, ctx)` 返回 JSON 查重键，同一运行时按实例名、版本和键共享在执行的调用或成功结果。不同授权范围应隔离运行时。

## 占用、失败与接续

- **调整占用**：受调度的插件用 `ctx.setUsage({cpu: 1})` 提交完整新用量，省略的额度即归还。返回 `ok: false` 时保留原占用，查 `reasons` 或 `paused`，需要等待时 `await ctx.wait()` 后重新申请。子项需要父项持有的唯一名额时，先用 `ctx.setUsage({})` 让出，再等子项竞争。
- **报告与保存**：`ctx.report(value)` 报告可合并的进度。需要接续时，用 `await ctx.save(progress)` 保存非空接续信息。恢复时由 `resume(progress, ctx)` 按原身份续办，原输入在 `ctx.input`。本地 `run` 不自动落盘。
- **确认失败**：已确认当前调用终止且失败时，调用 `ctx.fail(reason)` 抛出脱敏原因，任其向外传播。保存进度后抛普通异常会保留接续机会；子调用的 `fail` 也只确认子调用。外部受理不明时保留身份，按[托管恢复规则](docs/hosting.md#保存和恢复)核对。
- **停止**：用 `ctx.signal` 响应停止。共享调用的最后一个等待者离开时才通知它停止。可选的 `cancel(progress, ctx)` 处理已保存的外部工作；关闭服务时按接续处理。

## 维护与复跑

用 `node src/cli.ts --help` 查命令，`pnpm run check` 检查类型。用 `node workflows/local.ts` 核对三镜头与调用快照，`node workflows/scheduled.ts` 核对并发、取消和让出额度。用 `bun run build` 分别构建 `dist/just-run.min.mjs` 和可选的 `dist/generate.mjs`。设计取舍见[请求与执行](docs/records.md#请求与执行)。
