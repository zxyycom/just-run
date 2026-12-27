# 按地址连接已有服务

从 Node 源码按地址提交普通请求、读取整批回执，用 `@just-run/remote`。它不读取实例配置，也不启动服务。要在应用中用 `call` 取业务值或按实例名连接，用 [Runtime](../../runtime/README.md#连接服务)。

## 离线核对提交号和等待条件

用 Node.js 24.18+，在[准备好的源码环境](../../../docs/development/setup.md#从本仓运行)进入 `plugins/service/remote/`。如果只需要地址客户端，也可以单独准备同版源码：

1. 保留 `plugins/{contracts,dsl,schema}` 和 `plugins/service/remote` 的相对布局。
2. 在 `dsl`、`schema`、`remote` 各自运行 `pnpm install --ignore-workspace --prod --frozen-lockfile --ignore-scripts`。`contracts` 无需安装依赖。
3. 在应用中将 `@just-run/remote` 链到 `remote`。

在 `remote` 目录运行：

```sh
node --input-type=module <<'JS'
import { checkId, jobPending } from "@just-run/remote";

checkId("trial-text");
console.log(jobPending("queued"), jobPending("paused"));
JS
```

输出 `true false`。`checkId` 遇到无效提交号会抛错。`jobPending` 只对 `queued` 和 `running` 返回真，暂停也会结束等待。判断任务是否成功要看[各项回执](../docs/requests/batches.md#根据回执继续)。

## 查询已有批次

在应用中[链接同版源码包和依赖](../../../docs/development/setup.md#单独消费源码入口)。`openRemote` 调用时就会探活，先确认地址可信。跨机须用 HTTPS，连接 HTTPS 必须用 `tokenEnv` 指定令牌环境变量名。`signal` 可中断客户端等待，不会取消服务上的工作。

```js
import { openRemote } from "@just-run/remote";

export async function follow(connect, id, tokenEnv, signal) {
  const client = await openRemote({ connect, tokenEnv, signal });
  const receipt = await client.query(id);
  return client.wait(receipt);
}
```

## 按值提交新请求

用 `client.submit(id, request)` 传请求对象。普通值和已有的 `{ sha256, size }` 引用可直接提交。请求中出现 `$file`、`$eagle` 或 `$library` 键时，Remote 会先查一次目标槽位：

- Remote 按[完整请求展开任务](../../dsl/README.md#保留调度要求)，包括指向 `schedule` 中某个值的引用。展开后落在可达调用槽内的本地输入会被拒绝，不读文件，也不提交。
- 只在槽外出现的同名字段仍是数据。Remote 原样提交请求，保留引用和 `schedule`，由服务校验调度。

提交中断时按原号查询；已有回执时，传给 `client.wait` 以便[核对接管和执行身份](../docs/requests/batches.md#根据回执继续)。

要授权读取本地文件，用[批次命令](../docs/requests/files.md#授权本机附件)。要从 JR 请求中提交或控制执行，用 [Service 客户端动作](../README.md#先预览一次查询)。
