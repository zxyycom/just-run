import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareOrders, waitForReceipt } from "../../workflows/support/orders.ts";

test("上游已受理：重启后按最后一次保存的进度续查原单，不再发单", async () => {
  await using orders = await prepareOrders();
  const { id, submissionId } = await orders.interrupt([1, 2]);
  const receipt = await orders.reopen(host => waitForReceipt(host, id));

  assert.partialDeepStrictEqual(receipt, { submissionId, status: "done", items: [{ result: 17 }] });
  assert.equal(await orders.history(), "发b;查17/2;");
});
