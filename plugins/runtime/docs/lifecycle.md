# 管理插件实例

普通函数可以[直接装配为动作](assembly.md#纯代码装配与释放)。连接、事件源或动作环境需要独立启停时，先[安装 Node 包](../README.md#调用本地函数)，从 `@just-run/runtime/lifecycle` 导入 `createLifecycle`。只发事件的实例也可以单独使用。

用 `const app = createLifecycle(bindings)` 装配实例。装配只检查声明，首次申请才启动。先按使用方选择共享范围：

- 默认 `scope: "environment"` 在同一环境按绑定共享。并发首次申请共用一次启动，首次交付后保留至环境关闭。环境级实例只能依赖环境级实例。
- `scope: "use"` 只在一次申请的依赖图内复用。不同配置或版本用不同绑定或环境。

## 申请与释放实例

[lifecycle.mjs](../examples/lifecycle.mjs) 中的 `jr` 依赖缓存。使用方归还 `jr` 后，环境仍保留两者。关闭环境时先关 `jr`，再清缓存。

1. **确定所有者**：每个绑定用 `create(ctx)` 和可选的 `stop(value)` 管理自建实例，或用 `borrow: existing` 和可选的 `disconnect(value)` 借用外部对象，只断开本方连接。
2. **声明依赖**：`dependsOn` 列出依赖名。启动时用 `ctx.get(name)` 取已就绪的依赖，响应 `ctx.signal`。每取得一份资源就用 `ctx.defer(cleanup)` 登记逆序清理。启动失败会清理本次无人再用的资源，下次 `acquire` 可重试。
3. **按需申请**：用 `const lease = await app.acquire(name, { holder: "left" })` 申请，通过 `lease.value` 使用。`holder` 是必填的非空标记。可选的 `signal` 只取消本方等待或使用。
4. **结束本方使用**：用 `lease.defer(cleanup)` 登记退订或等待在途工作的步骤，最后 `await lease.release()`。
5. **核对与关闭环境**：`app.inspect()` 列出所有权、实例状态和持有者。`await app.close()` 拒绝新申请，先结束使用，再按依赖逆序关闭实例。

   重复关闭沿用同一次清理。钩子失败查 `binding`、`instance`、`stage` 和 `cause`；多项失败查 `AggregateError.errors`。

## 同时限制实例和动作

从包根导入 `createResources`，将**同一个返回对象**传给 `createLifecycle(bindings, { resources })` 和 `createRuntime({ plugins, resources })`。两个同名池不会共同限流。

`openActions` 使用项目自己的额度，服务使用服务端额度。没有资源需求时仍可直接用函数或生命周期，不需要启动服务。

在 [lifecycle.mjs](../examples/lifecycle.mjs) 中，`const resources = createResources({ memory: 3 })` 供缓存和计数共用。用 `resources.usage().memory` 查实际占用：

1. 缓存的 `uses: { memory: 2 }` 在进入 `create` 前获配。复用同一实例只占 2 份，独立实例分别申请。`borrow` 不能声明 `uses`。
2. 计数动作只申请增量 `uses: { memory: 1 }`，执行时合计 3 份。调用结束后回到 2 份。默认环境级缓存即使释放最后一份 `lease` 仍保留，直到 `app.close()` 确认释放才归零。

`resources.available()` 查余量。`resources.setLimit("memory", 2)` 调整已有池的容量，不抢占已获配的份额。

需求超过容量会失败（实例启动错误的 `stage` 为 `admission`，`cause.code` 为 `exceeded`）；能容纳但余量不足则等待。例中若缓存常驻且上限降到 2，计数就需等扩容或释放。不要让关闭步骤互相等待，给可能阻塞的调用传入可撤销的 `signal`。

**动作中途调额**：两种申请都传动作自身的完整目标，不含实例份额；成功才归还省略的池。

- 立即尝试用 `ctx.setUsage(target)`，检查返回值的 `ok`。`exceeded` 表示超限，等归还也不够；`await ctx.wait()` 只通知重试。
- 必须排队时，给每次新申请取池内唯一编号，如 `const id = crypto.randomUUID()`。用 `await ctx.requestUsage({ memory: 1 }, { id, timeoutMs: 30000 })` 申请 1 份，成功返回时已获配。

  省略时限不自动超时。超时或 `ctx.cancelUsage(id)` 撤销成功时，等待以 `code: "cancelled"` 拒绝，不释放原占用。

**释放未确认**：自建实例启动中用 `ctx.defer` 登记回滚；创建成功后可由 `stop` 清理。

受限实例进入 `create` 后，缺少适用的释放钩子、清理抛错或返回 `"unconfirmed"` 都会保留占用。确认释放的钩子应正常结束且不返回值。

1. 查 `app.inspect()` 各绑定的 `instances`，按 `state: "unconfirmed"`、`stage` 和 `ticket` 对账。
2. 仅在外部已释放后，用原环境的 `app.confirmReleased(ticket)` 归还；重复确认返回 `false`。
