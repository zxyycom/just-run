# 执行已绑定的动作

已有动作绑定时，用 `@just-run/execution` 按[动作契约](../../docs/plugins/binding.md#模块与声明)校验输入并执行。只有清单和请求文件时，用 [Local](../local/README.md) 解析、绑定并运行。

用 Node.js 24.18+，把包名链接到[同版源码](../../docs/development/guide.md#单独消费源码入口)的 `plugins/execution`。保留相邻的 `contracts` 和 `schema`，在 `schema`、`execution` 按锁恢复依赖。下面两段代码在同一 ESM 模块中运行。

## 调用一次

`registry` 按动作名保存绑定。把计数函数绑定为 `count`，要求输入是非空字符串：

```js
import { executeAction, executeBatch } from "@just-run/execution";

const count = text => text.length;
const registry = new Map([["count", {
  version: "1", schema: { type: "string", minLength: 1 },
  plugin: { default: count },
}]]);
console.log(await executeAction({ registry }, "count", "abc")); // 3
```

直接调用 `count("")` 得到 `0`，通过动作传空串则在调用前被拒绝。

若按需绑定，可改用 `executeAction({ load }, "count", "abc")`，由异步函数 `load(name, input)` 返回本次的绑定表。

## 预检和执行一批任务

沿用上面的绑定。`executeBatch` 接收已展开的任务，`sources` 记录输入各处的原文位置，手写任务可用空对象。

```js
const tasks = [{ id: "a", action: "count", input: "hi", sources: {} }];
const batch = { registry, request: { tasks } };
console.log(await executeBatch(batch, true)); // 预览任务 a，输入为 "hi"
console.log(await executeBatch(batch));       // [{ id: "a", result: 2 }]
```

预览检查绑定和已知输入，不调用动作函数或查重函数 `key`。结果契约要等执行后才能检查。

本例无需调度内核。传入 `limits`、批次的 `request.schedule`，或选中的动作声明了 `uses` 时，预览和执行还需[准备内核](../../docs/development/guide.md#从本仓运行)。
[同批前置关系](../../docs/execution/scheduling.md#同批前置关系)可在本地预览，实际执行要提交托管批次。
