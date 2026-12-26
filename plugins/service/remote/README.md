# 按地址连接已有服务

Node 应用已知服务地址、只需提交或续查普通请求时，用 `@just-run/remote`。需要按实例名选择或启动服务时，用[本机实例管理](../../../docs/service/instances.md)。

## 离线核对提交号和等待条件

在[准备好的源码环境](../../../docs/development/guide.md#从本仓运行)进入 `plugins/service/remote/`，运行：

```sh
node --input-type=module <<'JS'
import { checkId, jobPending } from "@just-run/remote";

checkId("trial-text");
console.log(jobPending("queued"), jobPending("paused"));
JS
```

输出 `true false`。`checkId` 遇到无效提交号会抛错。`jobPending` 只对 `queued` 和 `running` 返回真，暂停也会结束等待。判断任务是否成功要看[各项回执](../../../docs/hosting/batches.md#根据回执继续)。

## 查询已有批次

在应用中[链接同版源码包和依赖](../../../docs/development/guide.md#单独消费源码入口)。`openRemote` 调用时就会探活：先确认地址可信，远程地址使用 HTTPS。`tokenEnv` 填环境变量名，`signal` 用于取消。

```js
import { openRemote } from "@just-run/remote";

export async function follow(connect, id, tokenEnv, signal) {
  const client = await openRemote({ connect, tokenEnv, signal });
  const receipt = await client.query(id);
  return client.wait(receipt);
}
```

新请求用 `client.submit(id, request)`，传普通请求对象。要授权读取本地文件，用[批次命令](../../../docs/hosting/files.md#授权本机附件)。跨语言对接见[服务协议](../../../docs/service/client-protocol.md)。
