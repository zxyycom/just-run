import { join } from "node:path";
import port from "./port.json" with { type: "json" };

// 端口由回环工作流写入；请求不能指定或切换站点。
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("需要合成站点端口");
export const origin = "http://127.0.0.1:" + port;
export const shared = {
  version: "fixture-1-" + port,
  root: join(import.meta.dirname, "blobs"),
  authorize: () => true,
};
