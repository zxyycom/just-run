# 读写与借用数据

在 [table.ts](../examples/table.ts) 中，[实例环境](lifecycle.md#申请与释放实例)持有数据提供方。采集器退出时只关闭自己的动作环境和绑定，统计方仍能借用同一张表。

直接使用同版源码时，`/data` 和 `/handoff` 的内存读写、传值和借用只需必装依赖。订阅内存数据变化或用它做增量交接时，Runtime 还要能导入 `@just-run/events`。

## 按消费方授权

先[安装 Node 包](../README.md#调用本地函数)。从包根导入 `createRuntime`，从 `@just-run/runtime/data` 导入 `createMemoryData`。

1. 用 `const store = createMemoryData()` 管理一个 JSON 值。可传 `{ schema, onError }` 校验内容、处理通知错误。
2. 为每个消费方单独绑定所需操作。例如用 `const binding = store.bind(["read"])` 创建只读绑定。
3. 用 `const jr = createRuntime({ plugins: binding.plugins })` 提供动作，所有者保留能再次授权的 `store`。

用 `jr.call(动作名, 输入)` 调用已绑定的操作。下表的 `version` 只含 `{ object, revision }`，`ref` 另有标识本次借用的 `lease`。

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

## 更新与释放数据

**并发写入**：`write`、`update`、`dispose` 在提交时核对版本。没有当前对象时抛错；版本不匹配时返回 `{ status: "conflict", current }`。先确认对象，再按业务需要重读、重算。

限流不能替代版本检查。校验失败不发布；发布后取消等待不会撤销写入。

**借用与释放**：成对绑定 `acquire`、`release`。同一 JS 环境中，用 `binding.view(ref).get("rows", 0)` 连续读标量，写入或销毁后仍读原修订。

每份借用都要单独取得，在 `finally` 中释放，不要用[共享键](assembly.md#管理共享状态)合并。释放、关闭绑定或关闭提供方都会使相应视图失效。内存引用不能跨绑定或重启使用。

**订阅与关闭**：有 `read` 权限时，`binding.subscribe(listener)` 返回退订函数。通知为版本对（`update` 另带 `patch`），销毁时为 `null`；缺报时以重新读取的快照为准。

结束使用后按顺序关闭：

1. `await jr.close()`，结束动作环境。
2. `binding.close()`，关闭消费方绑定。
3. 所有者调用 `store.close()`，关闭提供方。

**替换提供方**：同一子路径导出 `dataPlugins(handlers, required)`。只装配所需动作，缺少能力在装配时报告；第三方自行保证权限、提交和引用寿命。例如：

```js
const plugins = dataPlugins({ read: () => ({ object: "sample", revision: 1, value: 5 }) }, ["read"]);
```

## 选择交接方式

普通调用直接传值。同一 JS 环境里的读者还可从 `@just-run/runtime/handoff` 导入 `createHandoff`。
用 `const channel = createHandoff(source, request)` 选择读取方式，见 [dashboard.mjs](../examples/dashboard.mjs)。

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
- `delta` 需要 `read`、`describe` 和 `subscribe`。首次取快照，后续核对当前修订，合并连续的顶层替换。回调的 `update` 为 `initial`、`patch`、`unchanged` 或 `resync`。读取期间收到的后续变化留给下一轮。

  漏报或整体替换时，只有双方也允许 `value` 且请求指定 `resync: true` 才能补读同一对象的快照。

增量对象更换时，重新确认目标并建立新通道。等当前 `use` 结束后再 `await channel.close()`，绑定仍由原持有者关闭。
