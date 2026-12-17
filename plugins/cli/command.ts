import { parseArgs } from "node:util";

type Context = {
  get(value: unknown): Promise<unknown>;
  call(action: unknown, input: Record<string, string | number | boolean>): Promise<unknown>;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Option = {
  type: "string" | "integer" | "boolean";
  field: string;
  description: string;
  fallback?: string | number | boolean;
};

function option(key: string, spec: unknown): Option {
  const at = "options." + key;
  if (!record(spec) || !/^[a-zA-Z][\w-]*$/.test(key) || key === "help") throw new Error(at + "：无效选项");
  const { type, field = key, description = "", default: fallback } = spec;
  if (type !== "string" && type !== "integer" && type !== "boolean") throw new Error(at + "：需要 string、integer 或 boolean");
  if (typeof field !== "string" || !field || typeof description !== "string") throw new Error(at + "：字段或说明无效");
  if (fallback === undefined) return { type, field, description };
  if (type === "integer" && typeof fallback === "number" && Number.isSafeInteger(fallback) ||
      type === "string" && typeof fallback === "string" || type === "boolean" && typeof fallback === "boolean") {
    return { type, field, description, fallback };
  }
  throw new Error(at + "：默认值类型不符");
}

function describe(input: Record<string, unknown>) {
  const { name, description = "", positional = [], options = {}, exclusive = [] } = input;
  if (typeof name !== "string" || !name || typeof description !== "string") throw new Error("命令需要名称和文本说明");
  if (!Array.isArray(positional) || !positional.every((key): key is string => typeof key === "string" && !!key)) {
    throw new Error(name + "：positional 需要位置参数名数组");
  }
  if (!record(options)) throw new Error(name + "：options 需要选项表");
  if (!Array.isArray(exclusive) || !exclusive.every((key): key is string =>
    typeof key === "string" && Object.hasOwn(options, key))) throw new Error(name + "：exclusive 只能引用已声明的选项名");
  const flags: Record<string, { type: "string" | "boolean"; short?: string }> = Object.create(null);
  flags.help = { type: "boolean", short: "h" };
  const entries = Object.entries(options).map(([key, spec]) => {
    const item = option(key, spec);
    flags[key] = { type: item.type === "boolean" ? "boolean" : "string" };
    return { key, ...item };
  });
  const fields = [...positional, ...entries.map(item => item.field)];
  if (new Set(fields).size !== fields.length) throw new Error(name + "：参数目标字段重复");
  const usage = ["用法：" + name, ...positional.map(field => "<" + field + ">"), "[选项]"].join(" ");
  const conflict = exclusive.length ? "--" + exclusive.join("、--") + " 互斥" : "";
  const help = [
    usage, description,
    ...entries.map(({ key, type, description }) =>
      "  --" + key + (type === "boolean" ? "" : " <" + type + ">") + "  " + description),
    "  -h, --help  显示帮助", conflict,
  ].filter(Boolean).join("\n") + "\n";
  return { flags, entries, positional, usage, help, exclusive, conflict };
}

const failure = (error: unknown, exitCode: number) => ({
  stdout: "", stderr: (error instanceof Error ? error.message : "命令执行失败") + "\n", exitCode,
});

export default async function command(input: unknown, ctx: Context) {
  if (!record(input) || !record(input.action)) throw new Error("cli.command 需要 action 调用");
  if (input.output !== undefined && input.output !== "terminal" && input.output !== "json") {
    throw new Error("cli.command 的 output 可指定 terminal 或 json");
  }
  const { flags, entries, positional, usage, help, exclusive, conflict } = describe(input);
  const args = await ctx.get(input.args);
  if (!Array.isArray(args) || !args.every(arg => typeof arg === "string")) throw new Error("cli.command：args 需要字符串数组");
  const data: Record<string, string | number | boolean> = Object.create(null);
  try {
    const { values, positionals, tokens } = parseArgs({ args, options: flags, allowPositionals: true, tokens: true });
    if (values.help) return { stdout: help, stderr: "", exitCode: 0 };
    if (positionals.length !== positional.length) throw new Error(usage);
    positional.forEach((key, i) => { data[key] = positionals[i]; });
    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== "option") continue;
      if (seen.has(token.name)) throw new Error(token.rawName + " 重复");
      seen.add(token.name);
    }
    if (exclusive.filter(key => seen.has(key)).length > 1) throw new Error(conflict);
    for (const { key, type, field, fallback } of entries) {
      const value = values[key] ?? fallback;
      if (value === undefined) continue;
      if (type === "integer") {
        if (!/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error("--" + key + " 需要安全整数");
        data[field] = Number(value);
      } else if (typeof value === "string" || typeof value === "boolean") {
        data[field] = value;
      }
    }
  } catch (error) {
    return failure(error, 2);
  }

  try {
    const result = await ctx.call(input.action, data);
    if (input.output === "terminal") return result;
    if (input.output !== "json" && typeof result === "string") return { stdout: result, stderr: "", exitCode: 0 };
    return { stdout: JSON.stringify(result) + "\n", stderr: "", exitCode: 0 };
  } catch (error) {
    return failure(error, 1);
  }
}
