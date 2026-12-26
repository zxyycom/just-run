import { fork } from "node:child_process";
import { createSettings } from "@just-run/settings";
import options from "./options.json" with { type: "json" };
import { check } from "./model.mjs";

async function start(port) {
  const worker = fork(new URL("./server.mjs", import.meta.url), [String(port)], {
    execArgv: [], detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  try {
    const result = await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", code => reject(new Error("本机服务未能启动，退出码 " + code)));
    });
    // 同时启动时，只有成功监听的进程留下；输掉竞争的命令再做协议检查。
    check(result.port === port || result.error === "EADDRINUSE", "监听失败：" + result.error);
  } finally {
    if (worker.connected) worker.disconnect();
    worker.unref();
  }
}

async function probe(origin) {
  const result = await fetch(origin + "/health", { redirect: "error", signal: AbortSignal.timeout(3000) });
  check(result.ok && (await result.json()).service === "pick-board/1", "端口由其他程序占用");
}

export async function link({ mapFile, doc }, signal) {
  let origin;
  try {
    signal?.throwIfAborted();
    const { values: { port } } = await createSettings(options.settings).resolve("port");
    signal?.throwIfAborted();
    origin = "http://127.0.0.1:" + port;
    try {
      await probe(origin);
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED") throw error;
      signal?.throwIfAborted();
      await start(port);
      await probe(origin);
    }
    signal?.throwIfAborted();
    const response = await fetch(origin + "/register", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json", "X-Pick-Board": "1" },
      body: JSON.stringify({ mapFile, batchId: doc.batchId }),
    });
    const result = await response.json();
    check(response.ok && /^[\w-]{22}$/.test(result.id), result.error || "注册失败");
    return { url: origin + "/b/" + result.id + "/", serverPid: result.pid };
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error("无法连接 Pick Board" + (origin ? " " + origin : "") + "：" + error.message + "；保留映射，可用 open 重试：" + mapFile);
  }
}
