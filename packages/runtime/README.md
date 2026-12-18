# 在 Node 应用中调用 JR

准备 Node.js 24.18+ 和 ESM 项目（`package.json` 含 `"type": "module"`）。向提供方取得单独打包的 `@just-run/runtime`，放在项目根目录。JR 命令发行版带示例，库要另装；调用时不需要全局 JR。

```sh
pnpm add ./just-run-runtime-0.1.0.tgz
```

从本页同级的 `examples/` 或 `node_modules/@just-run/runtime/examples/` 复制 [count.mjs](examples/count.mjs) 或 [count.ts](examples/count.ts) 到项目根目录。运行 `node count.mjs` 或 `node count.ts`，都应输出 `5`。Node 不直接执行 `node_modules` 内的 TS 文件。TS 类型检查用 NodeNext，业务函数可接收包根导出的 `Runtime` 类型。

```js
import { createRuntime } from "@just-run/runtime";
const jr = createRuntime({ plugins: { count: text => text.length } });
try {
  console.log(await jr.call("count", "hello"));
} finally {
  await jr.close();
}
```

根入口等同于 `@just-run/runtime/runtime`，不加载清单和终端。动作名不带 `$`，输入和结果都是 JSON 值。要校验契约，可将 `count` 的函数换成 `{default: text => text.length, schema: {type: "string"}, resultSchema: {type: "integer"}}`。用 `uses` 声明占用时，创建环境要提供对应的 `limits`。

## 选择执行环境

保留上例的 `try … finally`，替换导入和创建 `jr` 的两行即可。三个环境都用 `await jr.call("count", "hello")` 取业务值。

**用项目清单**：在 `jr.yaml` 写 `exports: {actions: {count: ./text.mjs}}`，同目录的 `text.mjs` 写 `export default text => text.length;`。只打开受信项目，先恢复它的依赖。这里的 `count` 接收字符串；若改用 JR 笔记项目，按它的声明传 `{text: "hello"}`。

```js
import { openProject } from "@just-run/runtime/project";
const jr = await openProject("./jr.yaml");
```

切版时先打开并验证新环境，再关闭旧环境。Node 按模块 URL 缓存已导入的实现，换代码时用新模块路径或新进程。

**交给服务**：先确认服务已开放接收字符串的 `count`。本机已授权的具名实例可按配置启动；显式地址只连接已有服务。按授权选择一种：

```js
import { connectService } from "@just-run/runtime/service";
const jr = await connectService({ instance: "default" });
// 或 const jr = await connectService({ connect: "127.0.0.1:7310", tokenEnv: "JR_USER" });
```

`instance: "default"` 指向本机 `JR_HOME/instances/default/service.yaml`，需要本机管理密钥。显式地址只选受信目标；非回环连接必须用 HTTPS 和 `tokenEnv`。连接成功后，`jr.target` 是配置名或地址，`jr.instance` 是本次服务进程的身份。每次操作都核对进程身份；旧版 v1 服务没有实例头时，Node 客户端在同一连接核对探活正文。

## 中断与关闭

服务的 `call` 和 `submit` 都会提交一次，省略 `id` 时自动生成。需要跨进程接续时，发送前保存 `jr.target`、`jr.instance` 和自选的唯一提交号 `id`。

| 目的 | 服务方法 |
| --- | --- |
| 等业务值 | `await jr.call(name, input, {id})`，只有 `done` 返回业务值；暂停、失败、取消或受理不明时抛出 `ServiceError` |
| 先取回执 | `await jr.submit(name, input, {id})`，记录回执的 `id` 和 `status` |
| 查一次原单 | `await jr.query(id)` 必须传原号。仅在回执为 `done` 时取 `items[0].result` |

从 `@just-run/runtime/service` 导入 `ServiceError`，核对错误中的 `target`、`instance`、`id` 和已知的 `action`，结合 `stage` 和 `status` 判断。提交被明确拒绝是 `rejected`，未收到可靠回执是 `unknown`。等待时授权失效是 `stage: "wait"`、`status: "interrupted"`，不表示提交失败。中断后连回原服务查原号；服务重启后先核实状态目录和新进程身份。不要换号重发或改在本地执行。

本地动作保存过接续信息后，取消未获确认或普通异常会使 `call` 抛出带 `status: "unconfirmed"` 的错误，需核对上游。

`call` 的选项可传 `signal` 请求中止本地工作或停止等待远端响应。`close()` 拒绝新调用，本地等待结算，服务连接只停止本方等待（`status: "closed"`），不取消服务端工作。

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
