import { checkId, jobError, jobPending, openClient, type Connection } from "../../../src/client.ts";
import type { Context, Json } from "../../../src/model.ts";

type Job = Omit<Connection, "start"> & { id: string; wait?: boolean };

async function invoke({ id, wait, config, connect, tokenEnv }: Job, ctx?: Context, body?: Json) {
  checkId(id);
  try {
    // 只传连接字段，不从业务请求选择入口、启动服务或授权本地文件。
    const client = await openClient({ config, connect, tokenEnv, signal: ctx?.signal });
    if (body === undefined) return await (wait ? client.wait(id) : client.query(id));
    const receipt = await client.submit(id, body);
    return wait && jobPending(receipt.status) ? await client.wait(id) : receipt;
  } catch (error) {
    throw jobError(id, ctx?.signal.aborted ? new Error("已停止等待，请按原号查询") : error);
  }
}

export function request(input: Job & { request: Record<string, Json> }, ctx?: Context) {
  return invoke(input, ctx, input.request);
}

export function query(input: Job, ctx?: Context) {
  return invoke(input, ctx);
}
