import { Ajv } from "ajv";
import schema from "../resources/native.schema.json" with { type: "json" };
import { selectAccountPin } from "./accounts.ts";
import {
  checkActive,
  ConnectionRefused,
  readGateway,
  requestLocal,
  timedSignal,
  type ActionContext,
} from "./gateway.ts";

export { refresh } from "./accounts.ts";

type NativeRequest = {
  provider: string;
  account?: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

const validate = new Ajv({ ownProperties: true }).compile<NativeRequest>(schema);
export const accountSchema = schema.properties.account;

function encodeBody(body: NativeRequest["body"]) {
  try {
    const json = JSON.stringify(body);
    if (json?.startsWith("{")) {
      return json;
    }
  } catch {
    // 序列化异常可能包含正文中的字段名。
  }
  throw new Error("Magpie native：body 必须是可序列化的 JSON 对象");
}

function prepare(input: unknown) {
  if (!validate(input)) {
    const field = validate.errors?.[0]?.instancePath.split("/")[1];
    if (field === "headers") {
      throw new Error("Magpie native：headers 请求头不在允许范围或值无效");
    }
    throw new Error("Magpie native：请核对 provider、account、path、headers 和 body");
  }
  // 异步发现前固定本次请求，拒连后仅重新选择本机端口和账户路由。
  return {
    provider: input.provider,
    account: input.account,
    path: input.provider + "/" + input.path,
    headers: { ...input.headers },
    body: encodeBody(input.body),
  };
}

export default async function native(input: unknown, context?: ActionContext) {
  const signal = timedSignal(context?.signal, 120_000);
  checkActive(signal, "原生请求");
  const { provider, account, path, headers, body } = prepare(input);
  for (const retry of [false, true]) {
    const target = await readGateway(signal);
    const pin = await selectAccountPin(target, {
      provider,
      account,
      refresh: retry,
      signal,
    });
    const request = {
      path,
      body,
      headers: {
        ...headers,
        "X-Magpie-Account": pin,
        "Content-Type": "application/json; charset=utf-8",
      },
    };
    try {
      return await requestLocal(target.port, request, signal);
    } catch (error) {
      // 仅建连被拒能确认上次 POST 未送达。发现失败、响应错误和取消都不重放。
      if (retry || signal.aborted || !(error instanceof ConnectionRefused)) {
        throw error;
      }
    }
  }
}
