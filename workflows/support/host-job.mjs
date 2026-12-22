import { once } from "node:events";
import { appendFileSync } from "node:fs";

const calls = new URL("calls", import.meta.url);

// 先保存原单，再通知进程内或子进程外的测试可以关停宿主。
export default async function job(_, ctx) {
  appendFileSync(calls, "start;");
  await ctx.save("job-1");
  if (process.send) process.send("saved");
  else process.emit("jr-job-saved");
  if (!ctx.signal.aborted) await once(ctx.signal, "abort");
  ctx.signal.throwIfAborted();
}

export function resume(id, ctx) {
  appendFileSync(calls, "resume:" + id + ";");
  return { id, input: ctx.input };
}
