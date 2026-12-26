# 在应用中装配动作和回调

## 嵌入运行时

[安装 Node 包](../README.md#调用本地函数)后，由应用创建运行时，把 `jr` 传给业务函数，使用完毕再关闭。若多个调用共用连接或缓存，让应用[按依赖顺序管理实例](lifecycle.md)，单个调用结束时不要关闭共享实例。

## 在创建环境时选执行方

按[动作来源选择执行环境](../README.md#选择执行环境)。只要动作名、输入和结果约定一致，换执行方只需替换创建 `jr` 的代码。

本地环境不自动落盘。需要跨进程接续时，使用托管服务，提交前保存服务身份和提交号。等待中断后[按原号查回执](../README.md#中断与关闭)，不要改在本地重发。

## 纯代码装配与释放

`createRuntime` 的 `plugins` 按动作名绑定函数。要声明契约，改用带 `default` 函数的对象：

- 用 `schema` 和 `resultSchema` 校验输入和结果，直接传对象或布尔值。
- 还可声明 `version`、`key`、`resume`、`cancel`、`readOnly`、`uses`、`slots` 和 `callbacks`。

将下例保存为 `route.mjs`，运行 `node route.mjs`。应输出 `5`：`/via` 指定回调目标，`{}` 只是占位，`ctx.call(via, text)` 才把字符串 `"hello"` 交给 `count`。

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

若输入已给出实参，用 `slots` 声明槽位。用 `await ctx.get(value)` 取普通值或只读动作的结果，用 `await ctx.call(value)` 执行动作。

嵌套调用沿用当前的只读限制、校验、取消和额度，也计入[嵌套深度](../README.md#限制嵌套深度)。不要另建环境绕过这些约束。

## 管理共享状态

- **调用结果**：各本地环境独立持有绑定、结果和故障状态。同一环境中，动作绑定、版本和 `key(input, ctx)` 返回的 JSON 键都相同时，可复用在途调用或成功结果。修改返回值不会污染复用结果。键持续增加时应规划环境寿命。
- **额度**：上例的 `limits` 由同一环境的调用共享。常驻实例也要占用时，改用[共用资源池](lifecycle.md#同时限制实例和动作)。
- **数据与句柄**：动作只返回 JSON。需要共享对象时，按消费方[绑定数据操作](data.md)。应用自行释放句柄、[订阅和计时器](../README.md#本地事件和计时)。
