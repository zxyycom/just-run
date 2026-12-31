# 按地址连接已有服务

从 Node 源码按地址提交普通请求、读取整批回执，用 `@just-run/remote`。它不读取实例配置，也不启动服务。

`openRemote` 返回的 `health.batchEvents` 表示服务能力。
用 Node [续读批次事件](../docs/requests/batches.md#续读批次事件)时，先[另备 Service 源码包](../../../docs/development/setup.md#单独消费源码入口)，从 `@just-run/service/client` 导入 `openClient`，用 `await openClient({connect, tokenEnv})` 连接。

要在应用中用 `call` 取业务值或按实例名连接，用 [Runtime](../../runtime/README.md#连接服务)。从 JR 请求中提交或查询，用 [Service 客户端动作](../docs/requests/actions.md)。

## 离线核对提交号和等待条件

用 Node.js 24.18+，可直接在[准备好的源码环境](../../../docs/development/setup.md#从本仓运行)试跑，也可单独准备同版源码：

1. 保留 `plugins/{contracts,dsl,schema}` 和 `plugins/service/remote` 的相对布局。
2. 在 `dsl`、`schema`、`remote` 各自运行 `pnpm install --ignore-workspace --prod --frozen-lockfile --ignore-scripts`。`contracts` 无需安装依赖。

在 `plugins/service/remote/` 运行：

```sh
node --input-type=module <<'JS'
import { checkId, jobPending } from "@just-run/remote";

checkId("trial-text");
console.log(jobPending("queued"), jobPending("paused"));
JS
```

输出 `true false`。`checkId` 遇到无效提交号会抛错。`jobPending` 只对 `queued` 和 `running` 返回真，暂停也会结束等待。判断任务是否成功要看[各项回执](../docs/requests/batches.md#根据回执继续)。

## 查询已有批次

在应用中把 `@just-run/remote` [链接到准备好的源码包](../../../docs/development/setup.md#单独消费源码入口)。`openRemote` 调用时就会探活，先确认地址可信。
跨机须用 HTTPS，连接 HTTPS 必须用 `tokenEnv` 指定令牌环境变量名。`signal` 可中断客户端等待，不会取消服务上的工作。

```js
import { openRemote } from "@just-run/remote";

export async function follow(connect, id, tokenEnv, signal) {
  const client = await openRemote({ connect, tokenEnv, signal });
  const receipt = await client.query(id);
  return client.wait(receipt);
}
```

## 按值提交新请求

保存唯一提交号 `id`，用 `const receipt = await client.submit(id, request)` 取得批次回执。普通值和已有的 `{ sha256, size }` 引用可直接提交。

只有请求中出现 `$file`、`$eagle` 或 `$library` 键时，Remote 才查服务的[槽位表](../../contracts/README.md#找到请求中的本地附件)，按[完整请求展开任务](../../dsl/README.md#转发前只检查任务)：

- 确认没有可达的本地输入时，原样提交请求，保留引用和 `schedule`，由服务校验调度。槽外的同名字段仍是数据，也会随请求发出。
- 找到本地输入或无法确认槽位时，停止提交，不读本地文件。槽位表格式错误会带上查询的 HTTP 状态码；缺少动作绑定则指出调用位置。

### 判断是否已经提交

- 已有回执时，用 `await client.wait(receipt)` 续查并[核对接管和执行身份](../docs/requests/batches.md#根据回执继续)。
- 错误的 `submission` 为 `"rejected"` 时，本次未发单或已被明确拒绝。需要交接本地文件时，改用[支持授权补传的批次命令](../docs/requests/files.md#授权本机附件)。
- `submission` 为 `"unknown"` 或提交中途取消时，重新连接原实例，用 `client.query(id)` 查原号，不换号重投。
