import assert from "node:assert/strict";
import { test } from "node:test";
import { waitForReceipt } from "../support/host.ts";
import { prepareOrders } from "./orders.ts";

test("上游已受理：重启后按最后一次保存的进度续查原单，不再发单", async () => {
  await using orders = await prepareOrders();
  const { id, submissionId } = await orders.interrupt([1, 2]);
  const receipt = await orders.reopen(host => waitForReceipt(host, id));

  assert(submissionId, "首次提交需要返回接管身份");
  assert.equal(receipt.submissionId, submissionId);
  assert.equal(receipt.status, "done");
  assert.equal(receipt.items.length, 1);
  assert.partialDeepStrictEqual(receipt.items[0], { status: "done", result: 17 });
  assert.equal(await orders.history(), "发b;查17/2;");
});
