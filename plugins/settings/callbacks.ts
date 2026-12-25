import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { asJson, checkName } from "../../src/bindings.ts";
import type { Json } from "../../src/model.ts";
import { schema, validator } from "../schema/index.ts";
import { selectProvider, withProviderCancellation, type ProviderSelection } from "./providers.ts";

const diagnostics = {
  aborted: "回调调用已取消；动作若已开始，取消不代表副作用已撤销",
  configuration: "无法装配回调目标，请检查全局 JR 项目的公开本地动作、依赖及声明",
  "nested-input": "回调实参不能指定其他动作，请从目标槽位移除调用表达式",
  "caller-schema": "回调调用方的 Schema 无效，请检查 schema 和 resultSchema 声明",
  "caller-input": "回调实参不符合调用方输入契约，请检查传入的 JSON 数据",
  "caller-result": "回调结果不符合调用方返回契约，请核对 resultSchema 与目标的返回值",
  "target-input": "回调实参不符合目标动作的输入契约，请核对目标 schema",
  "target-result": "回调目标未返回符合其契约的 JSON，请检查目标实现与 resultSchema",
  "target-failed": "回调目标执行失败，请检查目标实现及其运行环境",
  unconfirmed: "回调目标的执行结果待核对，不能直接重试",
} as const;

class CallbackError extends Error {
  readonly code: keyof typeof diagnostics;
  constructor(code: keyof typeof diagnostics) {
    super(diagnostics[code]);
    this.name = code === "aborted" ? "AbortError" : "SettingsCallbackError";
    this.code = code;
  }
}

type ActionErrorCode = "configuration" | "nested-input" | "target-input" | "target-result" | "target-failed" | "unconfirmed";
const actionCodes = new WeakMap<object, ActionErrorCode>();

// 只认本适配层标记的错误，不读取目标异常附带的 code 或其他属性。
export function settingsActionError(code: ActionErrorCode): Error {
  const error = new CallbackError(code);
  actionCodes.set(error, code);
  return error;
}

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
  context: { home?: string; jrHome?: string; env?: NodeJS.ProcessEnv; schema?: unknown; resultSchema?: unknown } = {},
): { name: string; call(input: unknown, signal?: AbortSignal): Promise<unknown> } {
  const home = context.home ?? homedir();
  const binding = selectProvider(selection, home);
  if (binding.use !== "action") throw new Error("回调需要 use: action 的提供方绑定");
  if (Object.keys(binding.with).length !== 1 || !Object.hasOwn(binding.with, "action")) {
    throw new Error("回调绑定的 with 只能包含 action");
  }
  const action = binding.with.action;
  try { checkName(action, "回调动作"); if (action.includes("$")) throw Error(); } catch { throw new Error("回调动作名无效"); }
  const jrHome = context.jrHome ?? (context.env ?? process.env).JR_HOME ?? join(home, ".jr");
  if (typeof jrHome !== "string" || !isAbsolute(jrHome) || process.platform === "win32" && !/^[a-z]:[\\/]/i.test(jrHome)) {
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
        let actions;
        try {
          actions = await import("./global.ts");
        } catch {
          throw settingsActionError("configuration");
        }
        if (signal?.aborted) throw cancelled();
        let result;
        try {
          result = await actions.callSettingsAction(action, value, jrHome, signal);
        } catch (error) {
          const code = error !== null && typeof error === "object" ? actionCodes.get(error) : undefined;
          throw new CallbackError(code ?? "target-failed");
        }
        if (signal?.aborted) throw cancelled();
        return check(result, contract.output, "caller-result");
      });
    },
  };
}
