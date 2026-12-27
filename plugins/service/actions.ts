import { checkId, jobError, jobPending, openActionClient, type ActionTarget, type ExecutionControl } from "./client.ts";
import type { Context } from "@just-run/contracts";
import type { Json } from "@just-run/contracts/values";

type Job = ActionTarget & { id: string; wait?: boolean };

async function invoke(input: Job, ctx?: Context, body?: Json) {
  const { id, wait } = input;
  checkId(id);
  try {
    const client = await openActionClient(input, ctx?.signal);
    if (body === undefined) return await (wait ? client.wait(id) : client.query(id));
    const receipt = await client.submit(id, body);
    return wait && jobPending(receipt.status) ? await client.wait(receipt) : receipt;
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

export async function controlExecutions(input: ActionTarget & ExecutionControl, ctx?: Context) {
  const { id, op, executionIds } = input;
  return (await openActionClient(input, ctx?.signal)).controlExecutions({ id, op, executionIds });
}

export async function queryControl(input: ActionTarget & { id: string }, ctx?: Context) {
  return (await openActionClient(input, ctx?.signal)).queryControl(input.id);
}

export async function queryExecutions(input: ActionTarget & { executionIds: string[] }, ctx?: Context) {
  return (await openActionClient(input, ctx?.signal)).queryExecutions(input.executionIds);
}
