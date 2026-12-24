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

export function isHelp(token: string) {
  return token === "-h" || token === "--help" || token === "--help=cli";
}

// 命令词前的选项由所在层消费；子命令只能改变后续参数的读法。
export function commandLine(args: string[]) {
  const values = new Map<string, string | true>();
  let index = 0;
  let help: string | undefined;

  function next(options: Map<string, Option>, positional?: { field: string } | { usage: string }): string | undefined {
    while (index < args.length) {
      const token = args[index];
      if (token === "--") return;
      if (token === "-" || !token.startsWith("-")) return token;
      ++index;
      if (isHelp(token)) {
        help = token;
        continue;
      }
      const equal = token.indexOf("=");
      const flag = equal < 0 ? token : token.slice(0, equal);
      const key = flag.slice(2);
      const option = flag.startsWith("--") && options.get(key);
      if (!option) {
        // 首个位置参数之后的未知选项可能是误传的敏感值，不回显原文。
        if (positional) {
          if ("field" in positional) {
            throw new Error("未知选项；" + positional.field + " 以 - 开头时，请把选项移到前面并在值前加 --");
          }
          throw new Error("未知选项\n" + positional.usage);
        }
        throw new Error("未知选项 " + flag);
      }
      if (values.has(key)) throw new Error(flag + " 重复");
      if (option.type === "boolean") {
        if (equal >= 0) throw new Error(flag + " 是布尔选项，不能带值");
        values.set(key, true);
      } else if (equal >= 0) {
        values.set(key, token.slice(equal + 1));
      } else {
        const value = args[index];
        if (value === undefined || /^-./.test(value)) throw new Error(flag + " 需要值，以 - 开头的值请用 " + flag + "=值");
        values.set(key, value);
        ++index;
      }
    }
  }

  function select<T>(commands: Map<string, T>, options?: Map<string, Option>) {
    const word = options ? next(options) : args[index];
    if (word === undefined) return;
    const child = commands.get(word);
    if (!child) return;
    ++index;
    return { word, child, options: values.keys() };
  }

  function parse(params: Parameters, usage: string, group?: string): Input | undefined {
    const positionals: string[] = [];
    const last = params.positional.at(-1);
    while (index < args.length) {
      const positional = last && positionals.length
        ? params.positional[positionals.length] ?? (last.many ? last : { usage }) : undefined;
      const word = next(params.options, positional);
      if (word === undefined || params.stopAtPositional) {
        if (args[index] === "--") ++index;
        while (index < args.length) positionals.push(args[index++]);
        break;
      }
      positionals.push(word);
      ++index;
    }
    if (help) return;
    if (group && positionals.length) throw new Error(group + "：未知子命令 " + positionals[0] + "\n" + usage);
    return bind(params, usage, values, positionals);
  }

  return {
    select, parse,
    rest() {
      if (index + 1 === args.length && isHelp(args[index])) help = args[index];
      if (!help) return args.slice(index);
    },
    get cliHelp() { return help === "--help=cli"; },
    get empty() { return index === args.length && !values.size; },
  };
}

function bind(
  { options, positional, exclusive }: Parameters, usage: string, values: Map<string, string | true>, positionals: string[],
): Input {
  const data: Input = Object.create(null);
  if (positionals.length > positional.length && !positional.at(-1)?.many) throw new Error(usage);
  positional.forEach(({ field, many, required }, i) => {
    if (required && i >= positionals.length) throw new Error(usage);
    if (many) data[field] = positionals.slice(i);
    else if (i < positionals.length) data[field] = positionals[i];
  });
  for (const keys of exclusive) {
    if (keys.filter(key => values.has(key)).length > 1) throw new Error(conflict(keys));
  }
  for (const [key, { type, field, fallback, required }] of options) {
    const value = values.get(key) ?? fallback;
    if (value === undefined) {
      if (required) throw new Error("缺少 --" + key + "\n" + usage);
      continue;
    }
    if (type === "integer") {
      if (!/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error("--" + key + " 需要安全整数");
      data[field] = Number(value);
    } else {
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
    const data = commandLine(args).parse(parameters, usage);
    if (!data) return success([usage, description, ...optionHelp(parameters)].filter(Boolean).join("\n") + "\n");
    return execute(output, () => ctx.call(input.action, data));
  } catch (error) {
    return failure(error, 2);
  }
}
