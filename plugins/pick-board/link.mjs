import { fork } from "node:child_process";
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

export async function link({ mapFile, doc }) {
  const port = Number(process.env.PICK_BOARD_PORT ?? 41789);
  const origin = "http://127.0.0.1:" + port;
  try {
    check(Number.isInteger(port) && port >= 1024 && port <= 65535, "PICK_BOARD_PORT 需要 1024–65535 的整数");
    try {
      await probe(origin);
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED") throw error;
      await start(port);
      await probe(origin);
    }
    const response = await fetch(origin + "/register", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json", "X-Pick-Board": "1" },
      body: JSON.stringify({ mapFile, batchId: doc.batchId }),
    });
    const result = await response.json();
    check(response.ok && /^[\w-]{22}$/.test(result.id), result.error || "注册失败");
    return { url: origin + "/b/" + result.id + "/", serverPid: result.pid };
  } catch (error) {
    throw new Error("无法连接 Pick Board " + origin + "：" + error.message + "；保留映射，可用 open 重试：" + mapFile);
  }
}
