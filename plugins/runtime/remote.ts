import { object } from "@just-run/contracts/values";
import { openRemote } from "@just-run/remote";
import { serviceClient, type Service } from "./service-client.ts";

export { ServiceError, type Service, type Receipt } from "./service-client.ts";

export async function connectService(target: string | { connect: string; tokenEnv?: string }): Promise<Service> {
  const spec = typeof target === "string" ? { connect: target } : target;
  if (!object(spec) || !("connect" in spec) || "instance" in spec
    || Object.keys(spec).some(key => key !== "connect" && key !== "tokenEnv")) {
    throw new Error("需要显式 connect 地址");
  }
  return serviceClient(await openRemote({ connect: spec.connect, tokenEnv: spec.tokenEnv }));
}
