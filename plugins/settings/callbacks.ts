import { homedir } from "node:os";
import { join } from "node:path";
import { asJson } from "@just-run/contracts/json";
import { checkName, type Json } from "@just-run/contracts";
import { schema, validator } from "@just-run/schema";
import { localProviderRoot, selectProvider, withProviderCancellation, type ProviderEnv, type ProviderSelection } from "./providers.ts";

// 执行端只能报告目标侧的失败。取消和调用方契约由 Settings 自己判断。
const actionDiagnostics = {
  configuration: "无法装配回调目标，请检查全局 JR 项目的公开本地动作、依赖及声明",
  "nested-input": "回调实参不能指定其他动作，请从目标槽位移除调用表达式",
  "target-input": "回调实参不符合目标动作的输入契约，请核对目标 schema",
  "target-result": "回调目标未返回符合其契约的 JSON，请检查目标实现与 resultSchema",
  "target-failed": "回调目标执行失败，请检查目标实现及其运行环境",
  unconfirmed: "回调目标的执行结果待核对，不能直接重试",
} as const;

const diagnostics = {
  ...actionDiagnostics,
  aborted: "回调调用已取消；动作若已开始，取消不代表副作用已撤销",
  "caller-schema": "回调调用方的 Schema 无效，请检查 schema 和 resultSchema 声明",
  "caller-input": "回调实参不符合调用方输入契约，请检查传入的 JSON 数据",
  "caller-result": "回调结果不符合调用方返回契约，请核对 resultSchema 与目标的返回值",
} as const;

class CallbackError extends Error {
  readonly code: keyof typeof diagnostics;
  constructor(code: keyof typeof diagnostics, message: string = diagnostics[code]) {
    super(message);
    this.name = code === "aborted" ? "AbortError" : "SettingsCallbackError";
    this.code = code;
  }
}

type ActionErrorCode = keyof typeof actionDiagnostics;
export function isActionErrorCode(code: unknown): code is ActionErrorCode {
  return typeof code === "string" && Object.hasOwn(actionDiagnostics, code);
}

export type CallSettingsAction = (
  action: string, input: Json, jrHome: string, signal?: AbortSignal,
) => Promise<{ ok: true; value: Json } | { ok: false; code: ActionErrorCode }>;

function compile(input: unknown, output: unknown) {
  const schemaFor = (value: unknown, at: string) => validator(schema(value, at), at, { warnings: false });
  try {
    return { input: schemaFor(input, "回调输入"), output: schemaFor(output, "回调返回") };
  } catch {
    throw new CallbackError("caller-schema");
  }
}

function check(value: Json, validate: ReturnType<typeof validator>, code: "caller-input" | "caller-result") {
  try {
    if (!validate || validate(value)) return value;
  } catch {
    // 输入键、验证器异常及结果均不可出现在诊断中。
  }
  throw new CallbackError(code);
}

// 装配只确定授权和动作名；目标动作及其契约在实际调用时才加载。
export function bindSettingsCallback(
  selection: ProviderSelection,
  context: { home?: string; jrHome?: string; env?: ProviderEnv; schema?: unknown; resultSchema?: unknown } = {},
  callAction?: CallSettingsAction,
): { name: string; call(input: unknown, signal?: AbortSignal): Promise<unknown> } {
  const { home = homedir(), env = process.env } = context;
  const binding = selectProvider(selection, home);
  if (binding.use !== "action") throw new Error("回调需要 use: action 的提供方绑定");
  if (Object.keys(binding.with).length !== 1 || !Object.hasOwn(binding.with, "action")) {
    throw new Error("回调绑定的 with 只能包含 action");
  }
  const action = binding.with.action;
  try {
    checkName(action, "回调动作");
  } catch {
    throw new Error("回调动作名无效");
  }
  const jrHome = context.jrHome ?? (env.JR_HOME || join(home, ".jr"));
  if (!localProviderRoot(jrHome)) {
    throw new Error("回调需要本机绝对路径 JR_HOME");
  }
  const { schema: inputSchema, resultSchema } = context;
  let contract: ReturnType<typeof compile> | undefined;
  const cancelled = () => new CallbackError("aborted");
  return {
    name: action,
    call(input, signal) {
      return withProviderCancellation(signal, cancelled, async () => {
        contract ??= compile(inputSchema, resultSchema);
        let value;
        try {
          value = asJson(input, "回调输入");
        } catch {
          throw new CallbackError("caller-input");
        }
        check(value, contract.input, "caller-input");
        if (signal?.aborted) throw cancelled();
        if (callAction === undefined) throw new CallbackError("configuration", "回调缺少执行端，请传入 CallSettingsAction");
        let result;
        try {
          result = await callAction(action, value, jrHome, signal);
        } catch {
          throw new CallbackError("target-failed");
        }
        if (signal?.aborted) throw cancelled();
        if (!result.ok) throw new CallbackError(result.code);
        return check(result.value, contract.output, "caller-result");
      });
    },
  };
}
