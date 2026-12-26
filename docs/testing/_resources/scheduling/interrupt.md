# 原单接续样例：对照中断点和重放记录

按[隔离要求](../../strategy.md#隔离与证据)准备环境，在 JR 根目录运行。样例只调用进程内宿主和合成动作。

[`prepareOrders`](../../../../tests/hosting/orders.ts) 临时切换 `JR_HOME`，每次只准备一组。动作保存进度并暂停后，`interrupt` 在宿主正常关闭前复制检查点和增量。`reopen` 从副本打开宿主，回调结束后关闭。每轮结束时 `await using` 还原环境并清理临时目录。

```sh
node --input-type=module -e '
import { prepareOrders } from "./tests/hosting/orders.ts";
import { waitForReceipt } from "./tests/support/host.ts";

for (const pages of [[1], [1, 2]]) {
  await using orders = await prepareOrders();
  const { id, progress, submissionId, request } = await orders.interrupt(pages);
  const receipt = await orders.reopen(host => waitForReceipt(host, id));
  const history = await orders.history();
  const replay = await orders.reopen(host => host.submit(id, request));
  console.log({ progress, submissionId, resumed: receipt.submissionId, result: receipt.items[0].result,
    replayed: replay.submissionId, history, afterReplay: await orders.history() });
}
'
```

按[中断点的预期结果](../../scheduling.md#换一个中断点)，核对每组的三个提交身份、续查页码和重放前后的上游记录。要模拟更多次保存，在 `pages` 的候选列表中增加一组页码。
