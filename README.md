# Just Run

把一组相似请求写成公共输入和逐项差异。先预览每项会传给哪个插件、参数来自哪里，再在本地直接运行。示例使用合成素材，不访问外部服务。

## 运行三镜头示例

在仓库根目录使用 Node.js 24.18+ 和 pnpm。`--config` 选择你信任的本地模块；预览也会加载模块，模块的顶层代码应只做定义。

```powershell
pnpm install --frozen-lockfile
node src/cli.ts preview --config examples/local.yaml examples/shots.yaml
node src/cli.ts run --config examples/local.yaml examples/shots.yaml
node src/cli.ts run --config examples/local.yaml count hello
```

预览中看三项的 `id`、`action`、`input` 和 `sources`。时长分别为 5、5、10 秒。`sources` 把输入相对路径映射到请求原文的 JSON Pointer。运行时按项返回结果。最后一条命令把字符串 `hello` 传给普通函数，结果为 `5`。

## 写请求

同一个动作只跑一次时用 `run`。给它增加具名 `variants` 后，`run` 只作模板。不同动作混跑时，改用 `tasks`，每项写 `id` 和 `run`。项名只标识任务，输入中的 `id` 仍是插件参数。

```yaml
defs:
  text: hello
tasks:
  - id: first
    run: {$count: {$ref: '#/defs/text'}}
  - id: second
    run: {$count: 'world!'}
```

`$ref` 取本文档中的声明。`$merge` 从左到右合并对象，后者覆盖前者；变体对模板使用相同规则。数组、标量、调用表达式整体替换，`null` 表示实际值。每项独立展开，预览不运行求键或执行入口。

## 绑定插件

在[本地配置](examples/local.yaml)的 `plugins` 下把名字绑定到 JS 模块。路径相对配置文件。最简模块只需要 `export default text => text.length`。

| 配置 | 何时使用 |
| --- | --- |
| `module`、`version` | 指定受信模块及版本。实现或影响结果的配置变化时更换版本 |
| `slots` | 声明输入中可嵌套插件的位置，如 `/media/*/from`，`*` 匹配数组项。其他位置的普通数据按原值传入 |
| `readOnly` | 允许用 `ctx.get` 读取该实例；产生外部影响的动作由插件显式 `ctx.call` |
| `schema`、`resultSchema` | 分别校验声明输入和求值产出。传入替换参数时，在执行前再次校验输入 |
| `uses` | 实例开始执行时占用的具名额度，如 `{gpu: 1}`。没有声明的额度不占用 |

`default(input, ctx)` 返回 JSON 值或解析为该值的 Promise。可选 `key` 只求判定等价需要的输入。宿主先找原调用位置，首次访问才算键；同一实例、版本和授权范围内，同键调用共享进行中的工作和已保存结果。没有 `key` 时，不同位置独立执行。

## 在当前进程调度

受信配置的顶层 `limits` 决定共享上限。[示例配置](examples/managed.yaml)提供两份 `cpu`，每次调用 `count` 占一份。[请求](examples/batch.yaml)用 `schedule.limits` 约束本次运行，再用 `schedule.priority` 指定派发优先级。普通函数不需改动。

```powershell
node src/cli.ts run --config examples/managed.yaml examples/batch.yaml
```

这两项共享本次的一份额度。另一个批次可用同一调度器的剩余额度。各次 CLI 启动分属不同进程；需要多批次共享时，在同一程序中复用调度器。额度变化由持有调度器的宿主管理，请求只能约束本批。

在程序中使用 `loadConfig` 和 `expandRequest` 取得完整配置和本次调度选项。下例假设 `configPath` 指向上述受信配置，`request` 是已经读入的请求对象：

```ts
import { loadConfig } from "./src/config.ts";
import { expandRequest } from "./src/request.ts";
import { createRuntime } from "./src/runtime.ts";
import { createScheduler } from "./src/scheduler.ts";

const { registry, limits } = await loadConfig(configPath);
const { tasks, schedule } = expandRequest(request, registry);
const scheduler = createScheduler(limits ?? {});
const runtime = createRuntime(registry, [], scheduler);
const results = await runtime.run(tasks, "first", undefined, schedule);
```

调度器由宿主持有。插件接收自己的上下文。宿主调用 `scheduler.inspect()` 查询项名、嵌套路径、状态和额度不足原因，`usage()` 查询共享额度用量。`setLimit("cpu", 1)` 下调上限后保留当前占用；`pause(batchId, id)` 和 `resume(batchId, id)` 控制待发项。`subscribe(listener)` 订阅变更并返回取消订阅函数。`cleanup(batchId, id)` 只移除终态调度记录，已求值的结果仍由运行时保存。

嵌套调用同样遵守绑定的额度。求键与命中结果本身不占用执行名额。需要在执行中调整占用时，插件传入完整的新用量；省略某个名称即归还这份占用。申请失败时保留原用量，可检查 `reasons` 后选择是否等待：

```js
let admission = ctx.setUsage({ cpu: 1 });
while (!admission.ok) {
  await ctx.wait();
  admission = ctx.setUsage({ cpu: 1 });
}
```

若一个子调用需要父项正持有的唯一名额，父项先用 `ctx.setUsage({})` 主动让出，再等待子调用。让出的额度由所有等待者按优先级竞争。

## 复用和恢复

程序调用方从 `src/config.ts` 加载 `loadRegistry`，用 `src/request.ts` 的 `expand` 生成任务，交给 `src/runtime.ts` 的 `createRuntime`。下面以同一授权范围的本地调用为例：

```ts
const tasks = expand(request, registry);
const runtime = createRuntime(registry);
const first = await runtime.run(tasks, "one");
const saved = JSON.stringify(runtime.snapshot());
const restored = createRuntime(registry, JSON.parse(saved));
const original = await restored.run(tasks, "one");
const next = await restored.run(tasks, "two");
```

再次传入同一批次、项名和相同输入时，直接取已完成的结果。新批次重新判断哪些调用可共享。需要中途接续的插件用 `ctx.save(progress)` 记录进度，宿主从快照恢复时将进度交给可选的 `resume(progress, ctx)`。`ctx.input` 保留原输入，可再次按原位置取值。

`run` 的第三个参数可传 `AbortSignal`。一个等待者退出时，其余使用者继续等待。插件可以通过 `ctx.signal` 响应停止，按需提供 `cancel(progress, ctx)` 处理已保存的外部工作。调用方负责在可信环境保存快照和确认外部结果。

## 维护与复跑

调度依赖本仓锁定的子模块。请先运行 `git submodule update --init --recursive`。安装依赖后，在仓库根目录运行：

```powershell
pnpm run check
node workflows/local.ts
node workflows/scheduled.ts
```

后两条是手动工作流，分别用于验证三镜头的展开与快照恢复、进程内调度。

当前入口在本地进程内执行。命令结束后不会自动保存快照或接管外部工作。
