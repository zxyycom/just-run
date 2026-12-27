import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { withPnpm } from "../../../plugins/pnpm/pnpm.ts";

// 父进程正在接入同一工作区的另一个成员。即使锁失效也只允许操作它的离线现场。
const root = process.env.TMPDIR;
assert(root && process.env.JR_HOME === join(root, "home") && process.env.PNPM_CONFIG_OFFLINE === "true");
const workspace = await realpath(join(root, "ws"));
let applied = false;
await assert.rejects(withPnpm({
  directory: join(workspace, "apps/b"), operation: "add", target: join(root, "2.tgz"),
}, async () => { applied = true; }), error => {
  assert(error instanceof Error && error.message.includes(workspace));
  assert.match(error.message.replaceAll(workspace, ""), /无法独占 pnpm 工作区/);
  let cause = error;
  for (;;) {
    assert.doesNotMatch(cause.message.replaceAll(workspace, ""), /调度器|状态文件/);
    if (!(cause.cause instanceof Error)) break;
    cause = cause.cause;
  }
  assert("code" in cause);
  assert.equal(cause.code, "EADDRINUSE");
  return true;
});
assert(!applied, "争锁失败不能进入接入步骤");
