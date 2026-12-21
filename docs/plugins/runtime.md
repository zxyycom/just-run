# 在应用里调用动作

## 嵌入运行时

按 [Node 包说明](../../packages/runtime/README.md)安装 `@just-run/runtime`。插件实例由应用[装配和关闭](../../packages/runtime/README.md#管理插件实例)。若实例与动作[共用额度](../../packages/runtime/README.md#同时限制实例和动作)，实例声明长期占用，动作只声明本次额外用量。

## 在创建环境时选执行方

| 已有的实现 | 如何创建环境 |
| --- | --- |
| 应用内的函数 | `createRuntime` [装配函数](#纯代码装配与释放) |
| 受信项目 | `openProject` 按[项目清单](../projects/create.md)加载动作和依赖 |
| [已授权实例](../service/instances.md#选择与启停) | `connectService` 调用服务开放的动作 |

见[导入与连接示例](../../packages/runtime/README.md#选择执行环境)。业务函数只需接收 `jr`（包根的 `Runtime` 类型），用 `await jr.call(name, input, { signal })` 取 JSON 业务值。动作名不带 `$`。

## 纯代码装配与释放

动作对象用 `default` 提供函数，支持 `version`、`key`、`resume`、`cancel` 和[契约字段](contracts.md#动作字段) `schema`、`resultSchema`、`readOnly`、`uses`、`slots`、`callbacks`。Schema 直接传对象或布尔值。

将下例保存为 `route.mjs`，用 `node route.mjs` 验证回调收到的是字符串 `"hello"`，而非声明目标时的 `{}`：

```js
import { createRuntime } from "@just-run/runtime";

const jr = createRuntime({
  limits: { cpu: 1 },
  plugins: {
    count: {
      default: text => text.length, readOnly: true, uses: { cpu: 1 },
      schema: { type: "string" }, resultSchema: { type: "integer" },
    },
    route: {
      readOnly: true,
      callbacks: { "/via": { schema: { type: "string" }, resultSchema: { type: "integer" } } },
      default: ({ via, text }, ctx) => ctx.call(via, text),
    },
  },
});
try {
  console.log(await jr.call("route", { text: "hello", via: { $count: {} } })); // 5
} finally {
  await jr.close();
}
```

## 管理共享状态

- 插件内部用 [`ctx.get` 和 `ctx.call`](binding.md#嵌套调用与复用)，继承当前调用的只读限制、校验、取消与额度；不要另建环境绕开这些约束。`limits` 在同一环境的调用间共享。
- 各本地环境独立持有绑定、结果和故障状态。返回值隔离，修改不会污染[同键复用](binding.md#嵌套调用与复用)的结果。键持续增加时应规划环境寿命。
- 跨动作共享数据时，按消费方[绑定所需操作](../../packages/runtime/README.md#读写与借用数据)。动作只返回 JSON；[借用视图与增量读取](../../packages/runtime/README.md#选择交接方式)留在同一 JS 环境。应用自行释放句柄、[订阅和计时器](../../packages/runtime/README.md#本地事件和计时)。
- 关闭和错误处理见[中断与关闭](../../packages/runtime/README.md#中断与关闭)。本地环境不自动落盘；需要跨进程接续时用[托管服务](../hosting/recovery.md#保存和恢复)，中断后[按原号查回执](../hosting/batches.md#根据回执继续)。
