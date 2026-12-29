import { Ajv } from "ajv";
import schema from "../resources/native.schema.json" with { type: "json" };
import { selectAccountPin } from "./accounts.ts";
import { magpieSettings } from "./defaults.ts";
import {
  checkActive,
  readGateway,
  requestLocal,
  timedSignal,
  verifyIdentity,
  refreshHint,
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
  // 异步发现前固定本次请求。
  return {
    provider: input.provider,
    account: Object.hasOwn(input, "account") ? input.account : undefined,
    path: input.provider + "/" + input.path,
    headers: { ...input.headers },
    body: encodeBody(input.body),
  };
}

export default async function native(input: unknown, context?: ActionContext) {
  const signal = timedSignal(context?.signal, 120_000);
  checkActive(signal, "原生请求");
  const { provider, account, path, headers, body } = prepare(input);
  const target = await readGateway(signal, magpieSettings());
  const pin = await selectAccountPin(target, { provider, account, signal });
  // 缓存或共享发现之后实例可能已替换；失败时绝不发送或重放。
  await verifyIdentity(target.port, signal);
  const current = await readGateway(signal, target.settings);
  if (current.instance !== target.instance) {
    throw new Error("Magpie：发送前本机实例已变化；" + refreshHint);
  }
  checkActive(signal, "原生请求");
  return requestLocal(target.port, {
    path,
    body,
    headers: {
      ...headers,
      "X-Magpie-Account": pin,
      "Content-Type": "application/json; charset=utf-8",
    },
  }, signal);
}
