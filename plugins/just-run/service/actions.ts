import { checkId, jobError, jobPending, openClient, type Connection, type ExecutionControl } from "../../../src/client.ts";
import type { Context, Json } from "../../../src/model.ts";

type Target = Omit<Connection, "start">;
type Job = Target & { id: string; wait?: boolean };

// 只传连接字段，不从业务请求选择入口、启动服务或授权本地文件。
function service({ config, connect, tokenEnv }: Target, ctx?: Context) {
  return openClient({ config, connect, tokenEnv, signal: ctx?.signal });
}

async function invoke(input: Job, ctx?: Context, body?: Json) {
  const { id, wait } = input;
  checkId(id);
  try {
    const client = await service(input, ctx);
    if (body === undefined) return await (wait ? client.wait(id) : client.query(id));
    const receipt = await client.submit(id, body);
    return wait && jobPending(receipt.status) ? await client.wait(id, undefined, undefined, receipt.submissionId) : receipt;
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

export async function controlExecutions(input: Target & ExecutionControl, ctx?: Context) {
  const { id, op, executionIds } = input;
  return (await service(input, ctx)).controlExecutions({ id, op, executionIds });
}

export async function queryControl(input: Target & { id: string }, ctx?: Context) {
  return (await service(input, ctx)).queryControl(input.id);
}

export async function queryExecutions(input: Target & { executionIds: string[] }, ctx?: Context) {
  return (await service(input, ctx)).queryExecutions(input.executionIds);
}
