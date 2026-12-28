# 在 Node 应用中调用 JR

`@just-run/runtime` 让 Node 应用直接调用动作，拿到返回值。动作可以是[应用自己的函数](#调用本地函数)、[清单中的动作](#按声明调用动作)或[服务开放的动作](#连接服务)。本地调用无需全局 JR。

## 调用本地函数

准备 Node.js 24.18+ 和 ESM 项目（`package.json` 含 `"type": "module"`）。本例只需库 `@just-run/runtime`，无需命令包 `just-run`。

将提供方交付的独立包放到项目根目录，按实际文件名安装，例如 `pnpm add ./just-run-runtime-0.1.0.tgz`。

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

只调用本地函数时，可从 `@just-run/runtime/local` 导入。这个入口只接受 `createRuntime({ plugins })`，支持[输入和结果校验](examples/count.ts)、回调与取消。

根入口等同于 `@just-run/runtime/runtime`，还提供资源调度和[本地事件与计时](#本地事件和计时)。要让一个动作调用另一个动作并限制用量，见[用代码装配回调和额度](docs/assembly.md#纯代码装配与释放)。

### 试跑随包示例

从 `node_modules/@just-run/runtime/examples/` 或完整 JR 安装的 `packages/runtime/examples/` 复制文件到项目根目录再运行。TS 示例用 NodeNext 做类型检查。

| 要验证什么 | 独立示例 | 预期输出 |
| --- | --- | --- |
| 绑定计数函数，TS 版还校验输入和结果 | [`node count.mjs`](examples/count.mjs) 或 [`node count.ts`](examples/count.ts) | `5` |
| 缓存和动作共用额度，按依赖顺序关闭 | [`node lifecycle.mjs`](examples/lifecycle.mjs) | `5` |
| 生产方退出后借用同一张表 | [`node table.ts`](examples/table.ts) | `8` |
| 重启采集器、统计固定修订、刷新模拟界面 | [`node dashboard.mjs`](examples/dashboard.mjs) | `ok` |

## 选择执行环境

三种环境都用 `await jr.call(name, input, { signal })` 取业务值，第三个参数可省略。动作名不带 `$`，输入和结果都是 JSON 值。业务函数可接收包根导出的 `Runtime` 类型。

| 手里有什么 | 如何创建 `jr` | 用哪个动作名 |
| --- | --- | --- |
| 应用内的函数 | [`createRuntime({ plugins })`](#调用本地函数) | `plugins` 中的键 |
| 项目清单 | [`await openActions("./jr.yaml")`](#按声明调用动作) | 项目中的名字，如 `count` 或依赖的 `lib.count` |
| 已开放动作的服务 | [`await connectService(target)`](#连接服务) | 服务端的动作名 |

要改用清单或服务，在 [`count.mjs`](#调用本地函数) 中保留 `try … finally`，按下例替换前两行。这里假定 `count` 接收字符串；若实际动作接收对象，调用也要相应改为 `jr.call("count", { text: "hello" })`。

### 按声明调用动作

在 `count.mjs` 同级准备两个文件，再替换 `count.mjs` 的前两行：

- `jr.yaml`：`exports: {actions: {count: ./text.mjs}}`
- `text.mjs`：`export default text => text.length;`

```js
import { openActions } from "@just-run/runtime/actions";
const jr = await openActions("./jr.yaml");
```

在应用根目录运行 `node count.mjs`，仍输出 `5`。换用已有项目时，先确认来源可信、恢复依赖并核对动作声明。`openActions` 要求显式指定来源：

- **文件**：传清单路径。相对路径以进程工作目录为准，清单中的模块路径相对清单。
- **目录**：把两个文件复制到 `tools/`，改用 `openActions({ in: "./tools" })`，等同于 `openActions("./tools/jr.yaml")`。不向上查找，结果仍是 `5`。
- **全局**：`openActions({ global: true })` 选 `JR_HOME/jr.yaml`。`JR_HOME` 默认为 `~/.jr`。

缺少清单、动作或锁定制品时直接报错，不改查其他环境。要临时改用同一来源已下载的发行版，传第二个参数 `{ version: "lib@1.0.0" }`。`lib` 是直接依赖的别名，选版不修改项目的 `jr.lock`。

清单的 `runtime` 要求精确匹配 JR 宿主版本。直接用 Node 启动应用时，`@just-run/runtime` 的库版本不能充当宿主版本：

- 根清单声明了 `runtime`，`openActions` 就会失败。
- 只有依赖声明时，仍能打开项目。选中该依赖的动作才会在加载模块前失败，须改用版本匹配的 JR 执行。

### 重复调用会复用什么

连续调用同一项目时，只用 `openActions` 打开一次环境，最后再 `await jr.close()`。打开时读取根清单，首次用到动作时才沿依赖别名查找并绑定。

- **绑定**：并发首次调用同名动作只加载一次。后续调用复用绑定和已编译的契约，仍逐次检查输入、槽位、回调实参和权限。托管动作按实例复用连接。
- **结果**：上例没有查重函数 `key`。即使连续两次调用 `jr.call("count", "hello")`，本地函数也会执行两次。要共享在途调用或成功结果，见[按键复用](docs/assembly.md#管理共享状态)。
- **重试和换版**：入口模块首次加载失败，修复后可在同一环境重试。换项目、改清单或更新锁时，重新打开环境并试调所需动作，再关闭旧环境。Node 按模块 URL 缓存成功导入的代码；替换实现要换模块路径或用新进程。

### 在清单中指定服务

本地动作的 `uses` 受项目 `limits` 约束。要交给服务执行和计量，先确认[本机实例](#连接服务) `default` 已开放接收字符串的 `stringLength`。

在清单顶层加 `deployment: {count: {action: stringLength}}`，重新打开环境。原来的 `jr.call("count", "hello")` 只读本地声明，调用服务上的 `stringLength`。

- 要换实例，在 `action` 旁写 `instance: studio`。部署项的 `version` 核对项目解析出的动作版本，服务端修订由部署方管理。
- 实例或动作不可用时不回退到本地。要在缺绑定时也报错，把 `exports.actions.count` 改成 `{module: ./text.mjs, hosted: true}`。
- 跨进程只传 JSON 值。需要本地槽位调用或回调的组合应整体部署。

只有显式绑定到服务的项目动作才支持指定 `id` 或调用 `submit`。先保存实例配置名和唯一提交号 `id`，再选一种：
用 `await jr.call("count", "hello", { id })` 等业务值，或用 `await jr.submit("count", "hello", { id })` 取回执。

`openActions` 返回的对象没有 `query` 方法。等待中断后，用原实例名[连接服务](#连接服务)，在服务客户端上调用 `await jr.query(id)` [查原单](#中断与关闭)，不要再次提交。

### 连接服务

已知服务端动作名时可以直接连接。试跑 `count.mjs` 前，确认服务开放了接收字符串的 `count`，再选一种方式替换前两行。

**按实例名**：`default` 读取本机 `JR_HOME/instances/default/service.yaml`，需要本机管理密钥。若获准按需启动，`JR_HOME` 还须已启用 JR 发行版。

```js
import { connectService } from "@just-run/runtime/service";
const jr = await connectService({ instance: "default" });
```

**按地址**：只连接已有服务。`/remote` 不接受实例名，不需要安装实例启动模块、服务端或调度内核：

```js
import { connectService } from "@just-run/runtime/remote";
const jr = await connectService({ connect: "127.0.0.1:7310", tokenEnv: "JR_USER" });
```

只连接受信目标，上例从环境变量 `JR_USER` 读取令牌。非回环地址须用 HTTPS，所有 HTTPS 连接都要用 `tokenEnv` 指定令牌变量名。服务方法按值提交，不授权读取本地文件。

连接成功后，`jr.target` 是配置名或服务地址，`jr.instance` 是服务进程身份。客户端每次操作都核对进程身份；旧版 v1 服务没有实例头时，在同一连接核对探活正文。

## 限制嵌套深度

Runtime 按异步调用链计层，允许有终止条件的递归。根动作是第 1 层，最多 64 层。同级调用不论串行还是并发都从父层计数。同一 JS 环境内切换实例或打包副本仍延续计数；跨进程重新计数。

直接调用普通函数时，可以从包根入口导入 `createDepthGuard`，给自己的递归设置独立上限。把保护器建在递归函数外面：

```js
import { createDepthGuard } from "@just-run/runtime";

const guard = createDepthGuard(32);
function sum(tree) {
  return guard(() => typeof tree === "number" ? tree : sum(tree.left) + sum(tree.right));
}
console.log(sum({ left: 2, right: 3 })); // 5
```

`createDepthGuard(maxDepth = 64)` 接受正安全整数。各保护器独立计层，不改 Runtime 上限。`guard(work)` 原样返回结果或 Promise；超限时在执行前同步抛出 `RangeError`。

## 中断与关闭

**本地调用**：输入、加载或执行出错时，检查错误的 `action`、`stage`（`input`、`load`、`execute`）、`status` 和原始原因 `cause`。区分 `failed`、`cancelled` 和 `unconfirmed`。

例如保存接续信息后抛普通异常或取消未获确认，需按 `unconfirmed` 查上游。错误可能含业务数据，对外报告前先脱敏。

**服务客户端**：`connectService` 返回的客户端用 `call` 或 `submit` 提交，二选一。省略 `id` 时自动生成。需要跨进程接续时，发送前保存 `jr.target`、`jr.instance` 和自选的唯一提交号 `id`。

| 目的 | 服务方法 |
| --- | --- |
| 等业务值 | `await jr.call(name, input, {id})`，只在 `queued`、`running` 时继续等；`done` 返回业务值，其他状态抛出 `ServiceError` |
| 先取回执 | `await jr.submit(name, input, {id})`，记录回执的 `id` 和 `status` |
| 查一次原单 | `await jr.query(id)` 查上述单项回执（项名 `default`）。仅在 `done` 时取 `items[0].result` |

提交号清理后可复用。比对两次回执的 `submissionId`（接管）、`items[0].taskId`（任务）和 `items[0].executionId`（执行）。`call` 轮询时会核对已知标识，旧服务可能未提供。

暂停或重跑需另用 JR 命令 `global-jr execution`。重跑保留任务号，另给执行号。

从与 `connectService` 相同的入口导入 `ServiceError`。核对错误的 `target`、`instance`、`id` 和已知的 `action`，再看 `stage` 和 `status`：

- `submit` 阶段的 `rejected` 表示未发出作业或收到明确拒绝；`unknown` 表示受理不明。`wait` 阶段的 `interrupted` 只表示等待中断。连回原服务查原号；服务重启后先核实状态目录和新进程身份，避免换号重发。
- `result` 阶段的 `failed`、`cancelled` 是已结算结果；`paused` 需要恢复，`unconfirmed` 需要核对原调用。`cause` 可含服务返回的诊断，不保证是远端插件的原始异常。

**结束使用**：传 `signal` 请求中止本地工作或停止等待远端响应。`await jr.close()` 拒绝新调用：

- 本地等待结算。共享 `resources` 时还会撤销本环境尚未进入动作的初始额度等待，不中止已进入的动作，也不关闭共用池。
- 服务连接只停止本方等待（`status: "closed"`），不取消服务端工作。

## 管理插件实例

多个使用方需要同一连接或事件源时，用 [`createLifecycle` 选择共享范围和关闭顺序](docs/lifecycle.md)。只想按键复用调用结果，见[管理共享状态](docs/assembly.md#管理共享状态)。

### 同时限制实例和动作

动作声明 `uses` 时，从根入口导入 `createRuntime`。只限制本环境的调用就传 `limits`；要把常驻实例的用量也计入上限，改传[共用的 `resources`](docs/lifecycle.md#同时限制实例和动作)。两者不能同时传。

## 跨动作共享数据

普通调用直接传值。同一 JS 环境中需要读写共享对象时，按消费方[授权和借用](docs/data.md)。若采集和显示的更新频率不同，按一致性要求[选择快照或增量读取](docs/data.md#选择交接方式)。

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

无数值事件用 `{source: "refresh", object: "demo"}` 订阅，调用 `await events.emit("refresh", "demo", 1)`。
`observe` 和 `emit` 的第三个参数是按上报类型、来源和对象递增的序号。

定时回调用包根的 `scheduleTime`，提前取消用 `stop()`：

```js
import { scheduleTime } from "@just-run/runtime";
const stop = scheduleTime({at: Date.now() + 1000}, async record => console.log(record.at), console.error);
```

时钟和记录类型为 `TriggerClock`、`TriggerRecord`。订阅和计时器独立于动作环境，由应用释放。
