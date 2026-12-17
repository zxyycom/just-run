import { parseArgs } from "node:util";

type Scalar = string | number | boolean;
export type Input = Record<string, Scalar | string[]>;
export type Terminal = { stdout: string; stderr: string; exitCode: number };
export type Output = "terminal" | "json" | undefined;
type Context = {
  get(value: unknown): Promise<unknown>;
  call(action: unknown, input: Input): Promise<unknown>;
};

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type Option = {
  type: "string" | "integer" | "boolean";
  field: string;
  description: string;
  fallback?: Scalar;
  label?: string;
  required?: boolean;
};

export function option(key: string, spec: unknown, defaultField = key): Option {
  const at = "options." + key;
  if (!record(spec) || !/^[a-zA-Z][\w-]*$/.test(key) || key === "help") throw new Error(at + "：无效选项");
  const { type, field = defaultField, description = "", default: fallback } = spec;
  if (type !== "string" && type !== "integer" && type !== "boolean") throw new Error(at + "：需要 string、integer 或 boolean");
  if (typeof field !== "string" || !field || typeof description !== "string") throw new Error(at + "：字段或说明无效");
  if (fallback === undefined) return { type, field, description };
  if (type === "integer" && typeof fallback === "number" && Number.isSafeInteger(fallback) ||
      type === "string" && typeof fallback === "string" || type === "boolean" && typeof fallback === "boolean") {
    return { type, field, description, fallback };
  }
  throw new Error(at + "：默认值类型不符");
}

export type Positional = { field: string; required: boolean; many: boolean };
export type Parameters = {
  positional: Positional[];
  options: Map<string, Option>;
  exclusive: string[][];
  stopAtPositional?: boolean;
};

export function validate(name: string, { positional, options, exclusive }: Parameters) {
  for (const keys of exclusive) {
    if (!keys.every(key => options.has(key)) || new Set(keys).size !== keys.length) {
      throw new Error(name + "：exclusive 只能引用不重复的已声明选项名");
    }
  }
  const fields = [...positional, ...options.values()].map(item => item.field);
  if (new Set(fields).size !== fields.length) throw new Error(name + "：参数目标字段重复");
}

function conflict(keys: string[]) {
  return "--" + keys.join("、--") + " 互斥";
}

export function optionHelp({ options, exclusive }: Parameters) {
  const lines = [];
  for (const [key, { type, label, description, fallback }] of options) {
    const suffix = type === "boolean" ? "" : " <" + (label ?? type) + ">";
    const value = fallback === undefined ? "" : "（默认：" + fallback + "）";
    lines.push(("  --" + key + suffix + "  " + description + value).trimEnd());
  }
  return [...lines, "  -h, --help  显示帮助", ...exclusive.map(conflict)];
}

export function flags(options: Map<string, Option>) {
  const flags: Record<string, { type: "string" | "boolean"; short?: string }> = Object.create(null);
  flags.help = { type: "boolean", short: "h" };
  for (const [key, item] of options) flags[key] = { type: item.type === "boolean" ? "boolean" : "string" };
  return flags;
}

// 宽松扫描只定位边界，不采信解析值。选项的值不算位置参数，显式 -- 之后也不再选子命令。
export function firstPositional(args: string[], options: ReturnType<typeof flags>) {
  const { tokens } = parseArgs({ args, options, strict: false, tokens: true });
  const first = tokens.find(token => token.kind !== "option");
  return first?.kind === "positional" ? first.index : undefined;
}

export function parse(args: string[], params: Parameters, usage: string, group?: string): Input | undefined {
  const { options, positional, exclusive, stopAtPositional } = params;
  const definitions = flags(options);
  const end = stopAtPositional ? firstPositional(args, definitions) : undefined;
  const { values, positionals: parsed, tokens } = parseArgs({
    args: end === undefined ? args : args.slice(0, end), options: definitions, allowPositionals: true, tokens: true,
  });
  if (values.help) return;
  const positionals = end === undefined ? parsed : args.slice(end);
  if (group && positionals.length) throw new Error(group + "：未知子命令 " + positionals[0] + "\n" + usage);
  const data: Input = Object.create(null);
  if (positionals.length > positional.length && !positional.at(-1)?.many) throw new Error(usage);
  positional.forEach(({ field, many, required }, i) => {
    if (required && i >= positionals.length) throw new Error(usage);
    if (many) data[field] = positionals.slice(i);
    else if (i < positionals.length) data[field] = positionals[i];
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new Error(token.rawName + " 重复");
    seen.add(token.name);
  }
  for (const keys of exclusive) {
    if (keys.filter(key => seen.has(key)).length > 1) throw new Error(conflict(keys));
  }
  for (const [key, { type, field, fallback, required }] of options) {
    const value = values[key] ?? fallback;
    if (value === undefined) {
      if (required) throw new Error("缺少 --" + key + "\n" + usage);
      continue;
    }
    if (type === "integer") {
      if (!/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error("--" + key + " 需要安全整数");
      data[field] = Number(value);
    } else if (typeof value === "string" || typeof value === "boolean") {
      data[field] = value;
    }
  }
  return { ...data };
}

export const failure = (error: unknown, exitCode: number): Terminal => ({
  stdout: "", stderr: (error instanceof Error ? error.message : "命令执行失败") + "\n", exitCode,
});

export function success(stdout: string): Terminal {
  return { stdout, stderr: "", exitCode: 0 };
}

export async function execute(output: Output, invoke: () => Promise<unknown>): Promise<Terminal> {
  try {
    const result = await invoke();
    if (output === "terminal") {
      if (!record(result) || typeof result.stdout !== "string" || typeof result.stderr !== "string" ||
          typeof result.exitCode !== "number" || !Number.isInteger(result.exitCode) || result.exitCode < 0 || result.exitCode > 255) {
        throw new Error("终端结果需要 stdout、stderr 字符串和 0 到 255 的整数 exitCode");
      }
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    }
    if (output !== "json" && typeof result === "string") return success(result);
    return success(JSON.stringify(result) + "\n");
  } catch (error) {
    return failure(error, 1);
  }
}

export default async function command(input: unknown, ctx: Context) {
  if (!record(input) || !record(input.action)) throw new Error("cli.command 需要 action 调用");
  const { name, description = "", positional = [], options = {}, exclusive = [], output } = input;
  if (output !== undefined && output !== "terminal" && output !== "json") {
    throw new Error("cli.command 的 output 可指定 terminal 或 json");
  }
  if (typeof name !== "string" || !name || typeof description !== "string") throw new Error("命令需要名称和文本说明");
  if (!Array.isArray(positional) || !positional.every((key): key is string => typeof key === "string" && !!key)) {
    throw new Error(name + "：positional 需要位置参数名数组");
  }
  if (!record(options)) throw new Error(name + "：options 需要选项表");
  if (!Array.isArray(exclusive) || !exclusive.every(key => typeof key === "string")) {
    throw new Error(name + "：exclusive 只能引用已声明的选项名");
  }
  const parameters = {
    positional: positional.map(field => ({ field, many: false, required: true })),
    options: new Map(Object.entries(options).map(([key, spec]) => [key, option(key, spec)])),
    exclusive: exclusive.length ? [exclusive] : [],
  };
  validate(name, parameters);
  const usage = ["用法：" + name, ...positional.map(field => "<" + field + ">"), "[选项]"].join(" ");
  const args = await ctx.get(input.args);
  if (!Array.isArray(args) || !args.every(arg => typeof arg === "string")) throw new Error("cli.command：args 需要字符串数组");
  try {
    const data = parse(args, parameters, usage);
    if (!data) return success([usage, description, ...optionHelp(parameters)].filter(Boolean).join("\n") + "\n");
    return execute(output, () => ctx.call(input.action, data));
  } catch (error) {
    return failure(error, 2);
  }
}
