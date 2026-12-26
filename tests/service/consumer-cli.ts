// 独立应用只用 @just-run/runtime/actions 的公开接口；本仓直接引用同名源码入口。
import { readFile } from "node:fs/promises";
import { openActions } from "../../plugins/runtime/actions.ts";

const [project, file] = process.argv.slice(2);
if (project === "--help") {
  console.log("consumer PROJECT REQUEST.json    {id, text, units}；路径相对调用目录");
} else {
  const input: unknown = JSON.parse(await readFile(file, "utf8"));
  if (!input || typeof input !== "object" || !("id" in input) || typeof input.id !== "string"
    || !("text" in input) || typeof input.text !== "string"
    || !("units" in input) || typeof input.units !== "number") throw new Error("需要 id、text 和 units");
  const { id, text, units } = input;
  const jr = await openActions({ in: project });
  const stop = new AbortController();
  // 测试父进程通过 IPC 等价地通知本命令停止等待，避免平台间信号差异。
  process.once("message", message => { if (message === "cancel") stop.abort(); });
  try {
    const value = await jr.call("check", { via: { $inspect: { id, text, units } } }, { signal: stop.signal });
    console.log(JSON.stringify(value));
  } catch (error) {
    const cancelled = stop.signal.aborted && error instanceof Error && "status" in error && error.status === "cancelled";
    console.error(cancelled ? "停止等待：" + id : error instanceof Error ? error.message : "调用失败");
    process.exitCode = 1;
  } finally {
    await jr.close();
    if (process.connected) process.disconnect();
  }
}
