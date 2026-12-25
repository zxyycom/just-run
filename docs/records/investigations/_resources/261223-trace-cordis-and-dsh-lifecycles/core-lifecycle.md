# 三版 Cordis 核心的生命周期对照

[选型报告](../../261223-trace-cordis-and-dsh-lifecycles.md)的实验记录。2026-12-23，在 Linux x86-64、Node.js 26.8.2 下，分进程比较[上游 rc.12](https://github.com/cordiverse/cordis/blob/01b396240ce47cf2779c40af9bc445bb748fe112/packages/core/src/fiber.ts)、[DSH 4.2.1](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/cordis/src/fiber.ts) 和[上游 rc.16](https://github.com/cordiverse/cordis/blob/9aba57ae1d6d648926535838a08f19ab2a0e3cd7/packages/core/src/fiber.ts)。DSH 从 rc.12 引入源码后独立编号。表中用可手动放行的 Promise 控制先后顺序，不比较耗时。

## 什么变化会让插件重启

三版分别先不提供 `feed`，再提供对象，把读数从 1 改为 2，撤下服务，最后用同一对象重新提供。

| 消费方式 | 实测结果 |
| --- | --- |
| 处理事件时调用 `ctx.get("feed")` | 消费者仅启动一次，依次读到无值、1、2、无值、2 |
| 声明 `inject: ["feed"]` | 先等待，提供服务后启动。改变读数未重启；撤下后清理，重新提供时第二次启动 |

[DSH 的通知逻辑](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/cordis/src/reflect.ts#L324-L386)按服务名和隔离范围筛选，再根据[所选实现的注册标识与实例修订](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/cordis/src/fiber.ts#L623-L668)决定启停。[rc.16 按服务名登记依赖者](https://github.com/cordiverse/cordis/blob/9aba57ae1d6d648926535838a08f19ab2a0e3cd7/packages/core/src/reflect.ts#L379-L413)。两种实现都能让未受影响的消费者保持运行。

rc.16 还实测了实验性 [`setInject`](https://github.com/cordiverse/cordis/blob/9aba57ae1d6d648926535838a08f19ab2a0e3cd7/packages/core/src/fiber.ts#L600-L615)：给运行中的插件增加缺失依赖 `labels`，插件停止，`settle()` 列出缺项；补齐后恢复，再删掉这项要求，原实例继续运行。

## 缺依赖与启动失败

- **等待依赖**：三版中，处于 `PENDING` 的消费者都能在提供方到达后启动。
- **启动失败**：让 `apply` 登记清理后抛错，三版都完成清理。换成健康的提供方仍为 `FAILED`。rc.12 和 DSH 的 `restart()` 仍报原错，显式 `update({})` 后恢复。rc.16 的 [`restart()`](https://github.com/cordiverse/cordis/blob/9aba57ae1d6d648926535838a08f19ab2a0e3cd7/packages/core/src/fiber.ts#L563-L599) 清除失败并安排重启，另等实例就绪才记作恢复。
- **启动中换版**：第 1 版启动未完时提交第 2 版，再让旧启动失败。三版都先清理第 1 版，再启动第 2 版。这里已经有新的激活请求。

## 谁负责撤销注册

给同一个 `Service` 实现 `add`。A、B 通过注入调用它，方法用 `this.ctx.effect` 登记；C 调用时改用服务构造函数保存的上下文。三版结果相同：初始 `ABC`，卸载 A 剩 `BC`，再卸载 B、C 仍剩 `C`，卸载服务才清空。

[Service 方法的调用上下文](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/cordis/src/utils.ts#L121-L205)会转给调用方；闭包里保存的服务上下文仍属于服务。JR 的[共享实例用例](../../../../../plugins/extensions/system-monitor/tests/monitor.test.mjs)采用显式归属：两位使用者各用 `lease.defer` 登记自己的 `jr.close()`。

## 清理与事件分发

| 操作 | rc.12 | DSH 4.2.1 | rc.16 |
| --- | --- | --- | --- |
| 手动开始异步退订，未结束便卸载插件 | 卸载先返回 | 等退订结束 | 等退订结束 |
| 退订尚未完成时再次调用同一退订函数 | 无等待对象 | 无等待对象 | 返回可等待对象 |
| 在 `effect` 初始化中同步触发卸载，再返回清理函数 | 仅观察到卸载完成 | 清理后卸载完成 | 清理后卸载完成 |
| 在依赖撤下后的清理中再创建 `effect` | 新注册执行 | 拒绝：`INACTIVE_EFFECT` | 拒绝：`NOT_LIVE` |
| 顺序监听 A、B、C，A 撤销 B | 仍调用 ABC | 只调用 AC | 只调用 AC |
| 另一次 `emit` 中 A 同步抛错 | 只调用 A，抛原错 | 调完 ABC 再抛 `AggregateError` | 调完 ABC 再抛 `AggregateError` |

前四项涉及 [DSH 的 P2 补丁](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/cordis/src/fiber.ts#L446-L586)。DSH 先登记清理责任再执行初始化，[子插件也先归入父级再通知观察者](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/cordis/src/fiber.ts#L292-L347)。rc.16 让同步初始化有机会交出清理函数，再[共享清理结果](https://github.com/cordiverse/cordis/blob/9aba57ae1d6d648926535838a08f19ab2a0e3cd7/packages/core/src/fiber.ts#L1001-L1076)。最后两项对应 [U4 从上游回移的修复](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/README.md#upstream)。

**跨插件的依赖顺序与同一插件内的清理顺序不同**。三版都按视图、汇总、数据源的顺序停止。卡住视图清理，另外两层都未开始。同一插件内分开登记两个异步 `effect`，三版均为 `开始2 → 开始1 → 结束2 → 结束1`。[JR 使用期实例](../../../../../plugins/runtime/lifecycle.ts)的两个创建期 `defer` 则为 `stop → 开始2 → 结束2 → 开始1 → 结束1`。

### 复现异步退订与卸载交错

在独立空目录中将以下 JavaScript 保存为 `probe.mjs`。用 pnpm 12.4.2 安装精确版本，将 rc.12 命名为 `upstream12` 以便与 rc.16 并存。

```sh
pnpm --ignore-workspace add --ignore-scripts --save-exact @deepseek-ai/cordis@4.2.1 cordis@4.0.0-rc.16 upstream12@npm:cordis@4.0.0-rc.12
node probe.mjs upstream12
node probe.mjs @deepseek-ai/cordis
node probe.mjs cordis
```

```js
const { Context } = await import(process.argv[2]);
const root = new Context(), barrier = Promise.withResolvers(), log = [];
let off;
const owner = root.plugin(ctx => {
  off = ctx.effect(() => async () => {
    log.push("start");
    await barrier.promise;
    log.push("end");
  });
});
await owner;
const first = off(), again = off();
const done = Promise.resolve(owner.dispose()).then(() => log.push("disposed"));
await new Promise(setImmediate);
const before = log.slice();
barrier.resolve();
await Promise.all([first, again, done]);
console.log({ before, log, canWaitAgain: !!again?.then });
```

`before` 记录放行前的事件，只有 rc.12 已出现 `disposed`；`canWaitAgain` 只有 rc.16 为真。这个脚本复现表中前两项，其余各项独立运行。

## 已发给 JR 的调用

[rc.16 的 `fiber.task` 与 `fiber.signal`](https://github.com/cordiverse/cordis/blob/9aba57ae1d6d648926535838a08f19ab2a0e3cd7/packages/core/src/fiber.ts#L1175-L1200)分别用于等待任务和发出中止信号。让 JR `count("hello")` 进入函数后等待，在此时卸载调用方。动作故意不检查信号，放行后才返回长度。

| 调用方式 | 放行前 | 放行后 |
| --- | --- | --- |
| 直接 `jr.call` | 已发出中止信号、清理、卸载完成 | 动作体结束，调用者拿到 5 |
| 用 `fiber.task` 登记 | 已发出中止信号，尚未清理 | 动作体结束，调用者拿到 5，随后清理并卸载 |
| 登记并把 `signal` 传给 `jr.call` | 已发出中止信号，尚未清理 | 动作体仍运行到返回，调用者收到 `cancelled`，随后清理并卸载 |

登记决定卸载是否等待，信号能否让动作提前停止取决于动作实现。这里观察的是同一进程中的 JR 调用，不能据此认定外部操作已撤销。
