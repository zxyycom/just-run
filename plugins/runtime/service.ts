import { object } from "@just-run/contracts/values";
import { connectService as connectRemote, type Service } from "./remote.ts";
import { serviceClient } from "./service-client.ts";

export { ServiceError, type Service, type Receipt } from "./remote.ts";

// 单文件也可作为子进程入口。worker 必须在调用方连接前接管，普通导入不启动它。
if (process.send && process.argv[2] === "--jr-worker") await import("@just-run/service/worker");

export async function connectService(
  target: Parameters<typeof connectRemote>[0] | { instance: string },
): Promise<Service> {
  if (!object(target) || !("instance" in target)) return connectRemote(target);
  if ("connect" in target || Object.keys(target).some(key => key !== "instance")) {
    throw new Error("需要显式 connect 地址或受信 instance 名称");
  }
  const address = target.instance;
  const { connectInstance } = await import("@just-run/service/instances");
  const client = await connectInstance(address);
  return serviceClient({
    target: address, health: client.health, query: client.query, wait: client.wait,
    submit: (id, value, signal) => client.submit(id, value, undefined, undefined, signal),
  });
}
