# 在 Node 应用中调用 JR

准备 Node.js 24.18+ 和 ESM 项目（`package.json` 含 `"type": "module"`）。向提供方取得单独打包的 `@just-run/runtime`，放在项目根目录。JR 命令发行版带示例，库要另装；本地执行不需要全局 JR。

```sh
pnpm add ./just-run-runtime-0.1.0.tgz
```

从本页同级的 `examples/` 或 `node_modules/@just-run/runtime/examples/` 任选一个文件复制到项目根目录运行。Node 不直接执行 `node_modules` 中的 TS 文件；类型检查用 NodeNext。

| 要验证什么 | 独立示例 | 预期输出 |
| --- | --- | --- |
| [调用函数](#选择执行环境) | [`node count.mjs`](examples/count.mjs) 或 [`node count.ts`](examples/count.ts) | `5` |
| [共享实例](#管理插件实例)、[与动作共用额度](#同时限制实例和动作)并按依赖顺序关闭 | [`node lifecycle.mjs`](examples/lifecycle.mjs) | `5` |
| [生产方退出后借用同一张表](#读写与借用数据) | [`node table.ts`](examples/table.ts) | `8` |
| [重启采集器、统计固定修订、刷新模拟界面](#选择交接方式) | [`node dashboard.mjs`](examples/dashboard.mjs) | `ok` |

## 选择执行环境

三个环境都接受 `await jr.call(name, input, { signal })`，第三个参数可省略。动作名不带 `$`，输入和结果都是 JSON 值。业务函数可接收包根导出的 `Runtime` 类型。

**直接绑定函数**：将下例保存为 `count.mjs`，执行 `node count.mjs`，应输出 `5`。

```js
import { createRuntime } from "@just-run/runtime";
const jr = createRuntime({ plugins: { count: text => text.length } });
try {
  console.log(await jr.call("count", "hello"));
} finally {
  await jr.close();
}
```

根入口等同于 `@just-run/runtime/runtime`。要校验契约，按 [count.ts](examples/count.ts) 将函数改为带 `default`、`schema` 和 `resultSchema` 的动作对象。用 `uses` 声明占用时，给 `createRuntime` 传本环境的 `limits` 或[共用的 `resources`](#同时限制实例和动作)，二选一。改用以下环境时，保留上例的 `try … finally`，替换前两行。

**用项目清单**：在 `jr.yaml` 写 `exports: {actions: {count: ./text.mjs}}`，同目录的 `text.mjs` 写 `export default text => text.length;`。只打开受信项目，先恢复它的依赖。这里的 `count` 接收字符串；若改用 JR 笔记项目，按它的声明传 `{text: "hello"}`。

```js
import { openProject } from "@just-run/runtime/project";
const jr = await openProject("./jr.yaml");
```

`openProject` 沿用项目依赖和锁，显式选版可传第二个参数 `{ version: "lib@1.0.0" }`（`lib` 是依赖别名）。动作和槽位按需加载。切版时新建环境并试调所需动作，再关闭旧环境。已装配的函数和已加载的绑定不会随源文件热更；Node 按模块 URL 缓存代码，换实现用新路径或新进程。

**从项目外调用**：沿用上面的字符串计数示例。把 `jr.yaml` 和 `text.mjs` 复制到应用根目录下的 `tools/`，将 `count.mjs` 中打开清单的一行换成：

```js
const jr = await openProject({ project: "./tools" }); // 等同于 openProject("./tools/jr.yaml")
```

在应用根目录运行 `node count.mjs`，结果仍为 `5`。相对路径以进程工作目录为准。字符串指定清单文件；`{ project: dir }` 选该目录的 `jr.yaml`，`{ global: true }` 选 `JR_HOME/jr.yaml`，分别对应 `run --project` 和 `run --global`。缺少项目、动作或锁定制品时直接报错。

**由项目指定服务**：本地动作使用项目的 `limits`。若清单增加顶层 `deployment: {count: {action: sharedCount}}`，原来的 `jr.call("count", "hello")` 会把字符串交给本机 `default` 实例开放的 `sharedCount`，由服务执行和计量。先核对实例授权和动作契约；需要其他实例时，在 `action` 旁写 `instance: "studio"`。

部署项的 `version` 核对项目解析出的动作版本，服务端修订由部署方管理。要强制托管，在动作声明上加 `hosted: true`，缺绑定即报错。只传 JSON 值；需要本地槽位调用或回调的组合应整体部署。

**接续托管调用**：先保存实际实例名和唯一提交号 `id`。只有已绑定的项目动作才支持指定 `id` 或 `submit`。用 `await jr.call("count", "hello", { id })` 等业务值，或 `await jr.submit("count", "hello", { id })` 取回执，二选一。

同一项目环境按实例复用连接。中断后按下例用原实例名新建服务客户端，用该客户端的 `await jr.query(id)` [查原单](#中断与关闭)。`openProject` 返回的对象没有 `query` 方法。

**交给服务**：先确认服务已开放接收字符串的 `count`。本机已授权的具名实例可按配置启动；显式地址只连接已有服务。按授权选择一种：

```js
import { connectService } from "@just-run/runtime/service";
const jr = await connectService({ instance: "default" });
// 或 const jr = await connectService({ connect: "127.0.0.1:7310", tokenEnv: "JR_USER" });
```

`instance: "default"` 指向本机 `JR_HOME/instances/default/service.yaml`，需要本机管理密钥。显式地址只选受信目标；非回环地址须用 HTTPS，所有 HTTPS 连接都要用 `tokenEnv` 指定令牌变量名。服务方法按值提交，不授权读取本地文件。

连接成功后，`jr.target` 是配置名或服务地址，`jr.instance` 是服务进程身份。客户端每次操作都核对进程身份；旧版 v1 服务没有实例头时，在同一连接核对探活正文。

## 限制嵌套深度

Runtime 按当前异步调用链计层，允许有终止条件的递归。根动作是第 1 层，最多 64 层。同级调用无论顺序执行还是并发执行，都从父层继续计数。切换同一 JavaScript 环境中的 Runtime 实例或打包副本会延续计数；跨进程调用重新计数。

直接调用普通函数时，可以从包根入口导入 `createDepthGuard`，给自己的递归设置独立上限。把保护器建在递归函数外面：

```js
import { createDepthGuard } from "@just-run/runtime";

const guard = createDepthGuard(32);
function sum(tree) {
  return guard(() => typeof tree === "number" ? tree : sum(tree.left) + sum(tree.right));
}
console.log(sum({ left: 2, right: 3 })); // 5
```

`createDepthGuard(maxDepth = 64)` 接受正安全整数。每个保护器只统计经过它的嵌套调用，不修改 Runtime 的上限。`guard(work)` 原样返回同步结果或 Promise；超限时在执行 `work` 前同步抛出 `RangeError`。

## 中断与关闭

**本地调用**：输入、加载或执行出错时，检查错误的 `action`、`stage`（`input`、`load`、`execute`）、`status` 和原始原因 `cause`。区分 `failed`、`cancelled` 和 `unconfirmed`。例如保存接续信息后抛普通异常或取消未获确认，需按 `unconfirmed` 查上游。错误可能含业务数据，对外报告前先脱敏。

**服务调用**：`call` 和 `submit` 都会提交，选一个即可。省略 `id` 时自动生成。需要跨进程接续时，发送前保存 `jr.target`、`jr.instance` 和自选的唯一提交号 `id`。

| 目的 | 服务方法 |
| --- | --- |
| 等业务值 | `await jr.call(name, input, {id})`，只在 `queued`、`running` 时继续等；`done` 返回业务值，其他状态抛出 `ServiceError` |
| 先取回执 | `await jr.submit(name, input, {id})`，记录回执的 `id` 和 `status` |
| 查一次原单 | `await jr.query(id)` 查上述单项回执（项名 `default`）。仅在 `done` 时取 `items[0].result` |

提交号清理后可复用。分次查询时，比对 `submit` 和 `query` 回执的 `submissionId`（接管）、`items[0].taskId`（任务）和 `items[0].executionId`（执行）。一次 `call` 轮询期间客户端会核对已知的这些标识；旧服务可能未提供。要暂停或重跑，用 JR 命令 `global-jr execution`。重跑保留任务号，另给执行号。

从 `@just-run/runtime/service` 导入 `ServiceError`。核对错误的 `target`、`instance`、`id` 和已知的 `action`，再看 `stage` 和 `status`：

- `submit` 阶段的 `rejected` 表示未发出作业或收到明确拒绝；`unknown` 表示受理不明。`wait` 阶段的 `interrupted` 只表示等待中断。连回原服务查原号；服务重启后先核实状态目录和新进程身份，避免换号重发。
- `result` 阶段的 `failed`、`cancelled` 是已结算结果；`paused` 需要恢复，`unconfirmed` 需要核对原调用。`cause` 可含服务返回的诊断，不保证是远端插件的原始异常。

**结束使用**：传 `signal` 请求中止本地工作或停止等待远端响应。`await jr.close()` 拒绝新调用，本地等待结算；使用共享 `resources` 时还会撤销本环境尚未进入动作的初始额度等待，不中止已进入的动作，也不关闭共用池。服务连接只停止本方等待（`status: "closed"`），不取消服务端工作。

## 管理插件实例

用 `@just-run/runtime/lifecycle` 的 `const app = createLifecycle(bindings)` 管理连接、事件源或动作环境。装配只检查声明，首次使用才启动。普通函数可以直接交给 `createRuntime`；只发事件的实例也可以独立存在。

1. **确定所有者**：每个绑定用 `create(ctx)` 和可选的 `stop(value)` 管理自建实例，或用 `borrow: existing` 和可选的 `disconnect(value)` 借用外部对象，只断开本方连接。
2. **声明依赖**：`dependsOn` 列出依赖名。启动时用 `ctx.get(name)` 取已就绪的依赖，响应 `ctx.signal`。每取得一份资源就用 `ctx.defer(cleanup)` 登记逆序清理。启动失败会清理本次无人再用的资源，下次 `acquire` 可重试。
3. **按需使用**：`const lease = await app.acquire(name, { holder: "left" })`，通过 `lease.value` 使用实例。`holder` 是必填的非空标记。用 `lease.defer(cleanup)` 登记本方退订或等待在途工作的步骤，最后 `await lease.release()`。可选的 `signal` 只取消本方等待或使用。
4. **核对与关闭**：`app.inspect()` 列出所有权、实例状态和持有者。`await app.close()` 拒绝新申请，先结束使用，再按依赖逆序关闭实例。重复关闭沿用同一次清理。钩子失败查 `binding`、`instance`、`stage` 和 `cause`；多项失败查 `AggregateError.errors`。

默认 `scope: "environment"` 在同一环境按绑定共享，并发首次申请共用一次启动，首次交付后保留至环境关闭。`scope: "use"` 只在一次申请的依赖图内复用。环境级实例只能依赖环境级实例；不同配置或版本用不同绑定或环境。

### 同时限制实例和动作

从包根导入 `createResources`，将**同一个返回对象**传给 `createLifecycle(bindings, { resources })` 和 `createRuntime({ plugins, resources })`。两个同名池不会共同限流。`openProject` 使用项目自己的额度，服务使用服务端额度。没有资源需求时仍可直接用函数或生命周期，不需要启动服务。

在 [lifecycle.mjs](examples/lifecycle.mjs) 中，`const resources = createResources({ memory: 3 })` 供缓存和计数共用。用 `resources.usage().memory` 查实际占用：

1. 缓存的 `uses: { memory: 2 }` 在进入 `create` 前获配。复用同一实例只占 2 份，独立实例分别申请。`borrow` 不能声明 `uses`。
2. 计数动作只申请增量 `uses: { memory: 1 }`，执行时合计 3 份。调用结束后回到 2 份。默认环境级缓存即使释放最后一份 `lease` 仍保留，直到 `app.close()` 确认释放才归零。

`resources.available()` 查余量。`resources.setLimit("memory", 2)` 调整已有池的容量，不抢占已获配的份额。需求超过容量会失败（实例启动错误的 `stage` 为 `admission`，`cause.code` 为 `exceeded`）；能容纳但余量不足则等待。例中若缓存常驻且上限降到 2，计数就需等扩容或释放。不要让关闭步骤互相等待，给可能阻塞的调用传入可撤销的 `signal`。

**动作中途调额**：两种申请都传动作自身的完整目标，不含实例份额；成功才归还省略的池。

- 立即尝试用 `ctx.setUsage(target)`，检查返回值的 `ok`。`exceeded` 表示超限，等归还也不够；`await ctx.wait()` 只通知重试。
- 必须排队时，给每次新申请取池内唯一编号，如 `const id = crypto.randomUUID()`。用 `await ctx.requestUsage({ memory: 1 }, { id, timeoutMs: 30000 })` 申请 1 份，成功返回时已获配。省略时限不自动超时。超时或 `ctx.cancelUsage(id)` 撤销成功时，等待以 `code: "cancelled"` 拒绝，不释放原占用。

**释放未确认**：自建实例启动中用 `ctx.defer` 登记回滚；创建成功后可由 `stop` 清理。受限实例进入 `create` 后，缺少适用的释放钩子、清理抛错或返回 `"unconfirmed"` 都会保留占用。确认释放的钩子应正常结束且不返回值。查 `app.inspect()` 各绑定的 `instances`，按 `state: "unconfirmed"`、`stage` 和 `ticket` 对账。仅在外部已释放后，用原环境的 `app.confirmReleased(ticket)` 归还；重复确认返回 `false`。

## 读写与借用数据

从 `@just-run/runtime/data` 导入 `createMemoryData`。`const store = createMemoryData()` 管理一个 JSON 值，可传 `{ schema, onError }` 校验内容、处理通知错误。所有者为每个消费方单独绑定所需操作。例如用 `const binding = store.bind(["read"])` 和 `createRuntime({ plugins: binding.plugins })` 提供只读动作，保留能再次授权的 `store`。

下表的 `version` 只含 `{ object, revision }`，`ref` 另有标识本次借用的 `lease`。按 [table.ts](examples/table.ts) 用 `jr.call(动作名, 输入)` 调用：

| 动作 | 输入 | 内存提供方的成功结果 |
| --- | --- | --- |
| `describe` | `{}` | 本绑定的 `operations`、`schema`、`lifetime: "instance"`、当前版本 `current`（无对象时为 `null`），以及全实例的借用数 `leases` 和保留版本数 `revisions` |
| `create` | `{ value }` | 对象不存在时创建，返回新 `object` 和 `revision: 0` |
| `read` | `{}` | 当前快照的独立副本 `{ object, revision, value }` |
| `write` | `{ ...version, value }` | 整体替换，返回新版本 |
| `update` | `{ ...version, patch }` | 仅替换对象的顶层字段，返回新版本 |
| `dispose` | `version` | `{ status: "disposed" }`，停止新读取和借用；重新创建会换 `object` |
| `acquire` | `{}` 或 `version` | 返回当前版本的 `ref`。指定版本须与当前一致，否则抛错 |
| `release` | 完整 `ref` | 在原绑定释放成功返回 `true`；重复或跨绑定释放返回 `false` |

**并发写入**：`write`、`update`、`dispose` 在提交时核对版本。没有当前对象时抛错；版本不匹配时返回 `{ status: "conflict", current }`。先确认对象，再按业务需要重读、重算。限流不能替代版本检查。校验失败不发布；发布后取消等待不会撤销写入。

**借用与释放**：成对绑定 `acquire`、`release`。用 `binding.view(ref).get("rows", 0)` 连续读标量，写入或销毁后仍读原修订。用 `finally` 释放每份借用。释放、关闭绑定或关闭提供方都会使相应视图失效。内存引用不能跨绑定或重启使用。

**订阅与关闭**：有 `read` 权限时，`binding.subscribe(listener)` 返回退订函数。通知为版本对（`update` 另带 `patch`），销毁时为 `null`；缺报时以重新读取的快照为准。结束使用后先 `await jr.close()`，再 `binding.close()`，最后由所有者 `store.close()`。

**替换提供方**：同一子路径导出 `dataPlugins(handlers, required)`。例如 `dataPlugins({ read: () => ({ object: "sample", revision: 1, value: 5 }) }, ["read"])` 可直接作为 `plugins`。只装配所需动作，缺少能力在装配时报告；第三方自行保证权限、提交和引用寿命。

## 选择交接方式

普通调用直接传值。同一 JS 环境里的读者还可从 `@just-run/runtime/handoff` 导入 `createHandoff`，用 `const channel = createHandoff(source, request)` 选择读取方式，见 [dashboard.mjs](examples/dashboard.mjs)。

1. 提供方传 `{ ...binding, scope, offer }`，消费方传 `{ scope, accept }` 和下列可选约束。`scope` 是双方一致的非空范围名，不授予权限。动作、视图和订阅取自**同一绑定**，不要拼接不同读者的接口。
2. `offer` 和 `accept` 是模式数组。按下表中 `consistency` 对应的顺序取第一个兼容模式，`require` 可限定只用一种。装配成功查 `channel.mode`、`channel.reason`；不兼容时抛错。

| `consistency` | 选择顺序 | 用法 |
| --- | --- | --- |
| `once`（默认） | `value` → `borrow` | 取一次当前值 |
| `fixed` | `borrow` → `value` | 每次必须传 `{ object, revision }`；版本不符就失败，不检索历史 |
| `latest` | `value` → `delta` | 每次按本轮读取的版本交付 |
| `changes` | `delta` | 按连续修订刷新同一对象 |

串行调用 `await channel.use(consume, version)`，第二个参数只接受版本对，不传借用引用。回调收到 `mode`、`object`、`revision` 和仅在回调内可用的 `get(...path)`，返回值就是 `use` 的结果。

- `value` 用 `read` 交付可独立保留的 `value`。要求独立副本设 `isolation: "copy"`，默认 `"readonly"`。
- `borrow` 用 `acquire`、`view`、`release` 读取标量，回调结束即释放。消费方要求校验完整内容（`schema` 不是 `true`）时，选允许校验的传值或增量模式。
- `delta` 需要 `read`、`describe` 和 `subscribe`。首次取快照，后续核对当前修订，合并连续的顶层替换。回调的 `update` 为 `initial`、`patch`、`unchanged` 或 `resync`。读取期间收到的后续变化留给下一轮。漏报或整体替换时，只有双方也允许 `value` 且请求指定 `resync: true` 才能补读同一对象的快照。

增量对象更换时，重新确认目标并建立新通道。等当前 `use` 结束后再 `await channel.close()`，绑定仍由原持有者关闭。

## 本地事件和计时

只在进程内响应变化时，无需打开项目或连接服务。保存为 `events.mjs`，执行 `node events.mjs`；下例只输出一次 `19`：

```js
import { createEvents } from "@just-run/runtime";
const events = createEvents(console.error);
try {
  const id = events.subscribe("low", {source: "balance", object: "demo", below: 20, reset: 30},
    ({ value }) => console.log(value));
  await events.observe("balance", "demo", 1, 19);
  await events.observe("balance", "demo", 2, 18);
  events.unsubscribe(id);
} finally {
  events.close();
}
```

无数值事件改用 `{source: "refresh", object: "demo"}` 订阅，调用 `await events.emit("refresh", "demo", 1)`。`observe` 和 `emit` 的第三个参数是按上报类型、来源和对象递增的序号。

定时回调用 `import { scheduleTime } from "@just-run/runtime"`，例如 `const stop = scheduleTime({at: Date.now() + 1000}, async record => console.log(record.at), console.error)`。提前取消用 `stop()`。时钟和记录类型为 `TriggerClock`、`TriggerRecord`。订阅和计时器独立于动作环境，由应用释放。
