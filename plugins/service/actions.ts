import { checkId, jobError, jobPending, openActionClient, type ActionTarget, type ExecutionControl } from "./client.ts";
import type { Context } from "@just-run/contracts";
import type { Json } from "@just-run/contracts/values";

type Job = ActionTarget & { id: string; wait?: boolean };
type ActionContext = Pick<Context, "signal">;

async function invoke(input: Job, operation: "query" | { request: Record<string, Json> }, signal?: AbortSignal) {
  const { id, wait } = input;
  checkId(id);
  try {
    const client = await openActionClient(input, signal);
    if (operation === "query") return await (wait ? client.wait(id) : client.query(id));
    const receipt = await client.submit(id, operation.request);
    return wait && jobPending(receipt.status) ? await client.wait(receipt) : receipt;
  } catch (error) {
    throw jobError(id, signal?.aborted ? new Error("已停止等待，请按原号查询") : error);
  }
}

export function request(input: Job & { request: Record<string, Json> }, ctx?: ActionContext) {
  return invoke(input, { request: input.request }, ctx?.signal);
}

export function query(input: Job, ctx?: ActionContext) {
  return invoke(input, "query", ctx?.signal);
}

export async function controlExecutions(input: ActionTarget & ExecutionControl, ctx?: ActionContext) {
  const { id, op, executionIds } = input;
  return (await openActionClient(input, ctx?.signal)).controlExecutions({ id, op, executionIds });
}

export async function queryControl(input: ActionTarget & { id: string }, ctx?: ActionContext) {
  return (await openActionClient(input, ctx?.signal)).queryControl(input.id);
}

export async function queryExecutions(input: ActionTarget & { executionIds: string[] }, ctx?: ActionContext) {
  return (await openActionClient(input, ctx?.signal)).queryExecutions(input.executionIds);
}
