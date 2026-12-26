# 在 Node 应用中调用 JR

`@just-run/runtime` 让 Node 应用直接调用动作，拿到返回值。动作可以是[应用自己的函数](#调用本地函数)、[清单中的动作](#按声明调用动作)或[服务开放的动作](#连接服务)。本地调用无需全局 JR。

## 调用本地函数

准备 Node.js 24.18+ 和 ESM 项目（`package.json` 含 `"type": "module"`）。完整 JR 安装目录带示例，库仍需另装。

向提供方取得独立的 `@just-run/runtime` 包，放到项目根目录。按实际文件名安装，例如：

```sh
pnpm add ./just-run-runtime-0.1.0.tgz
```

将下例保存为项目根目录的 `count.mjs`，运行 `node count.mjs`，应输出 `5`。

```js
import { createRuntime } from "@just-run/runtime";
const jr = createRuntime({ plugins: { count: text => text.length } });
try {
  console.log(await jr.call("count", "hello"));
} finally {
  await jr.close();
}
```

只调用本地函数时，可把导入路径换成 `@just-run/runtime/local`。这个入口只接受 `createRuntime({ plugins })`，支持输入和结果校验、回调与取消，不包含调度器、触发规则或服务。按 [count.ts](examples/count.ts) 把函数换成带 `default`、`schema` 和 `resultSchema` 的动作对象即可启用校验。

根入口等同于 `@just-run/runtime/runtime`，还提供资源调度和[本地事件与计时](#本地事件和计时)。用 `uses` 声明占用时，从根入口导入 `createRuntime`，传本环境的 `limits` 或[共用的 `resources`](lifecycle.md#同时限制实例和动作)，二选一。

### 试跑随包示例

从本页同级的 `examples/` 或 `node_modules/@just-run/runtime/examples/` 复制所选文件到项目根目录再运行。Node 不直接执行 `node_modules` 中的 TS 文件；类型检查用 NodeNext。

| 要验证什么 | 独立示例 | 预期输出 |
| --- | --- | --- |
| 函数绑定和契约校验 | [`node count.mjs`](examples/count.mjs) 或 [`node count.ts`](examples/count.ts) | `5` |
| [共享实例](lifecycle.md#管理插件实例)、[与动作共用额度](lifecycle.md#同时限制实例和动作)并按依赖顺序关闭 | [`node lifecycle.mjs`](examples/lifecycle.mjs) | `5` |
| [生产方退出后借用同一张表](data.md#读写与借用数据) | [`node table.ts`](examples/table.ts) | `8` |
| [重启采集器、统计固定修订、刷新模拟界面](data.md#选择交接方式) | [`node dashboard.mjs`](examples/dashboard.mjs) | `ok` |

## 选择执行环境

三个环境都接受 `await jr.call(name, input, { signal })`，第三个参数可省略。动作名不带 `$`，输入和结果都是 JSON 值。业务函数可接收包根导出的 `Runtime` 类型。

已有函数用 [`createRuntime`](#调用本地函数)。若要改用清单中的动作或连接服务，保留上面 `count.mjs` 的 `try … finally`，只替换前两行。两种环境的 `count` 都要能接收字符串。

### 按声明调用动作

在 `count.mjs` 同级放两个文件：

- `jr.yaml`：`exports: {actions: {count: ./text.mjs}}`
- `text.mjs`：`export default text => text.length;`

将 `count.mjs` 的前两行改成：

```js
import { openActions } from "@just-run/runtime/actions";
const jr = await openActions("./jr.yaml");
```

再次运行 `node count.mjs`，仍输出 `5`。换用已有项目时，先确认来源可信、恢复依赖并核对动作声明。例如 JR 笔记项目的 `count` 接收 `{text: "hello"}`，要相应修改 `jr.call` 的第二个参数。

`openActions` 沿用项目依赖和锁，按需加载动作和槽位。要指定依赖版本，传第二个参数 `{ version: "lib@1.0.0" }`（`lib` 是依赖别名）。

切版时新建环境并试调所需动作，再关闭旧环境。已装配的函数和已加载的绑定不会随源文件热更；Node 按模块 URL 缓存代码，换实现用新路径或新进程。

**从项目外调用**：沿用上面的字符串计数示例。把 `jr.yaml` 和 `text.mjs` 复制到应用根目录下的 `tools/`，将 `count.mjs` 中打开清单的一行换成：

```js
const jr = await openActions({ in: "./tools" }); // 等同于 openActions("./tools/jr.yaml")
```

在应用根目录运行 `node count.mjs`，结果仍为 `5`。相对路径以进程工作目录为准。

字符串指定清单文件；`{ in: dir }` 选该目录的 `jr.yaml`，`{ global: true }` 选 `JR_HOME/jr.yaml`，分别对应 `run --in` 和 `run --global`。缺少清单、动作或锁定制品时直接报错。

### 在清单中指定服务

本地动作使用项目的 `limits`。先核对实例授权和动作契约，再在清单增加顶层 `deployment: {count: {action: sharedCount}}`。

原来的 `jr.call("count", "hello")` 会把字符串交给本机 `default` 实例开放的 `sharedCount`，由服务执行和计量。需要其他实例时，在 `action` 旁写 `instance: "studio"`。

部署项的 `version` 核对项目解析出的动作版本，服务端修订由部署方管理。要强制托管，在动作声明上加 `hosted: true`，缺绑定即报错。只传 JSON 值；需要本地槽位调用或回调的组合应整体部署。

**接续托管调用**：只有已绑定的项目动作才支持指定 `id` 或 `submit`。

1. 保存实际实例名和唯一提交号 `id`。
2. 用 `await jr.call("count", "hello", { id })` 等业务值，或用 `await jr.submit("count", "hello", { id })` 取回执，二选一。

同一次 `openActions` 按实例复用连接。中断后按下例用原实例名新建服务客户端，用该客户端的 `await jr.query(id)` [查原单](#中断与关闭)。`openActions` 返回的对象没有 `query` 方法。

### 连接服务

已知服务上的动作名时，可绕过项目清单直接连接。要试跑 `count.mjs`，先确认服务已开放接收字符串的 `count`，再替换前两行。本机已授权的具名实例可按配置启动；显式地址只连接已有服务。按授权选择一种：

```js
import { connectService } from "@just-run/runtime/service";
const jr = await connectService({ instance: "default" });
```

只按地址连接已有服务时，可直接用 `/remote`。它不接受实例名，也不需要实例启动模块、服务端或调度内核：

```js
import { connectService } from "@just-run/runtime/remote";
const jr = await connectService({ connect: "127.0.0.1:7310", tokenEnv: "JR_USER" });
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

**本地调用**：输入、加载或执行出错时，检查错误的 `action`、`stage`（`input`、`load`、`execute`）、`status` 和原始原因 `cause`。区分 `failed`、`cancelled` 和 `unconfirmed`。

例如保存接续信息后抛普通异常或取消未获确认，需按 `unconfirmed` 查上游。错误可能含业务数据，对外报告前先脱敏。

**服务调用**：`call` 和 `submit` 都会提交，选一个即可。省略 `id` 时自动生成。需要跨进程接续时，发送前保存 `jr.target`、`jr.instance` 和自选的唯一提交号 `id`。

| 目的 | 服务方法 |
| --- | --- |
| 等业务值 | `await jr.call(name, input, {id})`，只在 `queued`、`running` 时继续等；`done` 返回业务值，其他状态抛出 `ServiceError` |
| 先取回执 | `await jr.submit(name, input, {id})`，记录回执的 `id` 和 `status` |
| 查一次原单 | `await jr.query(id)` 查上述单项回执（项名 `default`）。仅在 `done` 时取 `items[0].result` |

提交号清理后可复用。分次查询时，比对 `submit` 和 `query` 回执的 `submissionId`（接管）、`items[0].taskId`（任务）和 `items[0].executionId`（执行）。一次 `call` 轮询期间客户端会核对已知的这些标识；旧服务可能未提供。

要暂停或重跑，用 JR 命令 `global-jr execution`。重跑保留任务号，另给执行号。

从与 `connectService` 相同的入口导入 `ServiceError`：按地址连接用 `@just-run/runtime/remote`，按实例连接用 `@just-run/runtime/service`。核对错误的 `target`、`instance`、`id` 和已知的 `action`，再看 `stage` 和 `status`：

- `submit` 阶段的 `rejected` 表示未发出作业或收到明确拒绝；`unknown` 表示受理不明。`wait` 阶段的 `interrupted` 只表示等待中断。连回原服务查原号；服务重启后先核实状态目录和新进程身份，避免换号重发。
- `result` 阶段的 `failed`、`cancelled` 是已结算结果；`paused` 需要恢复，`unconfirmed` 需要核对原调用。`cause` 可含服务返回的诊断，不保证是远端插件的原始异常。

**结束使用**：传 `signal` 请求中止本地工作或停止等待远端响应。`await jr.close()` 拒绝新调用：

- 本地等待结算。共享 `resources` 时还会撤销本环境尚未进入动作的初始额度等待，不中止已进入的动作，也不关闭共用池。
- 服务连接只停止本方等待（`status: "closed"`），不取消服务端工作。

## 管理插件实例

连接、事件源需要按依赖顺序启停时，用 [`createLifecycle`](lifecycle.md) 声明所有者和依赖。默认在同一环境内按绑定共享实例，首次申请时启动。每次申请都要独立创建的实例用 `scope: "use"`。

### 同时限制实例和动作

常驻实例和动作争用同一资源时，把同一个[资源池](lifecycle.md#同时限制实例和动作)传给实例环境和动作环境。实例申报长期占用，动作只申报本次调用的增量。

## 跨动作共享数据

普通调用直接传值。同一进程中需要读写共享对象时，按消费方[授权和借用](data.md)。若采集和显示的更新频率不同，按一致性要求[选择快照或增量读取](data.md#选择交接方式)。

## 本地事件和计时

只在进程内响应变化时，无需读取清单或连接服务。保存为 `events.mjs`，执行 `node events.mjs`；下例只输出一次 `19`：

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

定时回调用包根的 `scheduleTime`，提前取消用 `stop()`：

```js
import { scheduleTime } from "@just-run/runtime";
const stop = scheduleTime({at: Date.now() + 1000}, async record => console.log(record.at), console.error);
```

时钟和记录类型为 `TriggerClock`、`TriggerRecord`。订阅和计时器独立于动作环境，由应用释放。
