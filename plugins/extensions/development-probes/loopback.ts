import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:net";

// 已持有的回环替身由调用方关闭；必须先把地址写入配置时，只短暂探测空闲端口。
export async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return "127.0.0.1:" + address.port;
}

export async function loopback() {
  await using probe = createServer();
  return await listen(probe);
}
