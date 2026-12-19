import { isStringArray, type Json } from "../../src/model.ts";
import {
  commandLine, execute, failure, option, optionHelp, record, success, validate,
  type Input, type Option, type Output, type Parameters, type Terminal,
} from "./command.ts";
import type { Stdin } from "../../src/input-source.ts";
import { inputFields, invokeWithInputs } from "./input-fields.ts";
import { invocation, quoteArg } from "./invocation.ts";

// 来源只在发现时使用，不向独立命令的 JSON 声明写入项目元数据。
export const commandOrigin = Symbol("commandOrigin");
type Origin = { project: string; name: string; version: string; alias?: string };
export type Declaration = Record<string, unknown> & { [commandOrigin]?: Origin };
type Scope = Parameters & { output: Output; optionFields?: ReadonlySet<string> };
type Example = string | { input: Declaration; args: string[] };
type Action = { target: string; syntax: string } & (
  | { mode: "parameters" | "argv" }
  | { mode: "file"; field: string }
);
type Node = {
  word: string;
  description: string;
  help: string[];
  examples: Example[];
  example?: Example;
  hasExamples?: boolean;
  origin?: Origin;
  aliases: string[];
  children: Map<string, Node>;
  groupOptions: Map<string, Option>;
  scope: Scope;
  action?: Action;
  fields?: ReturnType<typeof inputFields>;
};

function strings(value: unknown, at: string): string[] {
  if (value === undefined) return [];
  if (typeof value === "string") return [value];
  if (isStringArray(value)) return value;
  throw new Error(at + "：需要文本或文本数组");
}

function camel(key: string) {
  return key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

// 只把字段还原成参数；必填、互斥、整数范围等仍由实际的命令解析器判定。
function exampleArgs(node: Node, input: Declaration): string[] {
  if (!node.action) throw new Error("纯分组没有参数签名，请使用文本示例");
  if (node.action.mode === "argv") {
    if (Object.keys(input).length !== 1 || !isStringArray(input.args)) throw new Error("argv 示例只接受 args 字符串数组");
    return input.args;
  }

  const { positional, options, stopAtPositional } = node.scope;
  const fields = new Set(Object.keys(input));
  const words: string[] = [];
  const flags: string[] = [];
  let skipped: string | undefined;
  for (const { field, many } of positional) {
    if (!fields.delete(field)) {
      skipped ??= field;
      continue;
    }
    const value = input[field];
    const items = many ? value : [value];
    if (!isStringArray(items)) throw new Error(field + (many ? " 需要字符串数组" : " 需要字符串"));
    if (skipped && items.length) throw new Error("不能跳过位置参数 " + skipped);
    words.push(...items);
  }
  for (const [key, { field, type, fallback }] of options) {
    if (!fields.delete(field)) continue;
    const value = input[field];
    const flag = "--" + key;
    if (typeof value !== (type === "integer" ? "number" : type)) throw new Error(field + " 需要 " + type);
    if (type === "boolean") {
      if (value) flags.push(flag);
      else if (fallback !== false) throw new Error(flag + " 只有默认值为 false 时才能省略开关来传入 false");
    } else if (/^-./.test(String(value))) flags.push(flag + "=" + value);
    else flags.push(flag, String(value));
  }
  if (fields.size) throw new Error("未知参数字段 " + [...fields].join("、"));

  // 与子命令重名或以 - 开头的位置值不能被当成命令或选项；首项后透传的内容保持原样。
  const scanned = stopAtPositional ? words.slice(0, 1) : words;
  const separate = node.children.has(words[0]) || scanned.some(word => word !== "-" && word.startsWith("-"));
  const args = separate ? [...flags, "--", ...words] : stopAtPositional ? [...flags, ...words] : [...words, ...flags];
  if (!args.length && node.children.size) args.push("--");
  commandLine(args).parse(node.scope, node.action.syntax);
  return args;
}

function examples(node: Node, { example, examples }: Declaration, at: string): Example[] {
  function compile(input: unknown, where: string): Example {
    if (typeof input === "string") return input;
    if (!record(input)) throw new Error(where + "：需要文本或参数对象");
    try {
      const args = exampleArgs(node, input);
      if (args.some(arg => arg.includes("\0"))) throw new Error("参数不能包含空字符");
      return { input, args };
    } catch (error) {
      throw new Error(where + "：" + (error instanceof Error ? error.message : "无效参数"));
    }
  }
  // 详情可单独指定 example。帮助优先列 examples，但两处都要在发现时校验。
  const single = example === undefined ? [] : isStringArray(example) ? example : [compile(example, at + " example")];
  if (single.length) node.example ??= single[0];
  if (example !== undefined || examples !== undefined) node.hasExamples = true;
  if (examples === undefined) return single;
  if (typeof examples === "string") return [examples];
  if (!Array.isArray(examples)) throw new Error(at + " examples：需要示例数组");
  return examples.map((input, i) => compile(input, at + " examples[" + i + "]"));
}

// [--out-dir <路径>] 的占位符用于帮助，字段名取自选项或显式 field。
function parameters(at: string, parent: Scope, spec: Declaration, syntax = ""): Scope {
  const { options: named = {}, output = parent.output, exclusive = [] } = spec;
  if (!record(named)) throw new Error(at + "：options 需要选项表");
  if (output !== undefined && output !== "terminal" && output !== "json") {
    throw new Error(at + "：output 需要 terminal 或 json");
  }
  if (!isStringArray(exclusive)) throw new Error(at + "：exclusive 需要选项名数组");
  const changes = Object.entries(named);
  let options = changes.length ? new Map(parent.options) : parent.options;
  const positional: Parameters["positional"] = [];
  const groups = exclusive.length ? [...parent.exclusive, exclusive] : parent.exclusive;
  for (const [key, value] of changes) {
    if (value === null && options.delete(key)) continue;
    const item = typeof value === "string" ? { type: value } : value;
    options.set(key, option(key, item, camel(key)));
  }
  const declared = new Set<string>();
  const parts = syntax.match(/\[[^\]]*\](?:\.\.\.)?|[^\s]+/g) ?? [];
  for (let i = 0; i < parts.length; ++i) {
    const token = parts[i];
    const flag = /^(--[\w-]+)(?:[=\s]+<([^<>\s]+)>)?$/.exec(
      token.startsWith("[") && token.endsWith("]") ? token.slice(1, -1) : token,
    );
    if (flag) {
      const key = flag[1].slice(2);
      const required = !token.startsWith("[");
      let label = flag[2];
      if (required && !label && /^<[^<>\s]+>$/.test(parts[i + 1])) label = parts[++i].slice(1, -1);
      if (declared.has(key)) throw new Error(at + "：重复选项 --" + key);
      declared.add(key);
      const item = options.get(key) ?? option(key, { type: label ? "string" : "boolean" }, camel(key));
      if (label && item.type === "boolean") throw new Error(at + "：--" + key + " 是布尔选项，不能带值");
      if (options === parent.options) options = new Map(parent.options);
      options.set(key, { ...item, required, label });
      continue;
    }
    const raw = token.replace(/\.\.\.$/, "");
    const required = raw.startsWith("<") && raw.endsWith(">");
    const optional = raw.startsWith("[") && raw.endsWith("]");
    const inner = raw.slice(1, -1);
    const field = optional && inner.startsWith("<") && inner.endsWith(">") ? inner.slice(1, -1) : inner;
    const key = field.replace(/\.\.\.$/, "");
    if (!(required || optional) || !/^[\p{L}\p{N}_-]+$/u.test(key)) throw new Error(at + "：无效参数 " + token);
    if (positional.at(-1)?.many) throw new Error(at + "：多值参数必须是最后一个位置参数");
    if (required && positional.at(-1)?.required === false) throw new Error(at + "：必选位置参数应放在可选参数前");
    positional.push({ field: camel(key), required, many: token.includes("...") });
  }
  const scope: Scope = { options, positional, exclusive: groups, output };
  if (options !== parent.options || groups !== parent.exclusive) {
    validate(at, scope);
  } else if (positional.length) {
    // 分组已经核过选项和互斥组；只需检查本签名新增的位置字段。
    const inherited = parent.optionFields ??= new Set(Array.from(options.values(), item => item.field));
    const fields = new Set<string>();
    for (const { field } of positional) {
      if (inherited.has(field) || fields.has(field)) throw new Error(at + "：参数目标字段重复");
      fields.add(field);
    }
  }
  return scope;
}

// 先合并字面前缀，再从父级传递选项。声明顺序不决定继承关系。
type Branch = {
  children: Map<string, Branch>;
  group?: Declaration;
  action?: { target: string; syntax: string; spec: Declaration };
};

const metadata = new Set([
  "description", "help", "examples", "example", "aliases", "alias", "options", "exclusive", "output", "call", "argv", "stopAtPositional",
]);

// 省略 commands 时，清单展开和命令分派必须认出同一组签名。
export function isInlineCommand(key: string) {
  return key !== "commands" && !metadata.has(key);
}

export function commandPath(signature: string, at: string) {
  const parts = signature.trim().split(/\s+/).filter(Boolean);
  const words = [];
  for (const literal of parts) {
    if (/^[<\[-]/.test(literal)) break;
    if (/[<>\[\]]/.test(literal)) throw new Error(at + "：无效命令 " + literal);
    words.push(literal);
  }
  return { words, syntax: parts.slice(words.length).join(" ") };
}

function tree(spec: unknown, at = "cli", official = false) {
  const targets = new Set<string>();
  const root: Branch = { children: new Map() };
  function add(branch: Branch, value: unknown, at: string, syntax: string) {
    const item = typeof value === "string" ? { call: value } : value;
    if (!record(item)) throw new Error(at + "：需要命令或调用目标");
    if (branch === root && ("alias" in item || "aliases" in item)) {
      throw new Error(at + "：根命令不支持 alias 或 aliases，请在 exports.cli 下声明命令名，别名仅用于子命令");
    }
    if (item.inputFields !== undefined && item.call === undefined && item.commands !== undefined) {
      throw new Error(at + "：inputFields 需要 call");
    }
    if (item.argv !== undefined && typeof item.argv !== "boolean") throw new Error(at + "：argv 需要布尔值");
    if (item.argv && item.call === undefined) throw new Error(at + "：argv: true 需要 call");
    if (item.commands !== undefined && item.input !== undefined && item.call === undefined) {
      throw new Error(at + "：input: file 需要声明在带 call 的命令上");
    }
    if (item.stopAtPositional !== undefined && typeof item.stopAtPositional !== "boolean") {
      throw new Error(at + "：stopAtPositional 需要布尔值");
    }
    if (item.stopAtPositional && (item.call === undefined || item.argv)) {
      throw new Error(at + "：stopAtPositional: true 需要 call，不能与 argv: true 同用");
    }
    if (item.call !== undefined) {
      if (typeof item.call !== "string" || !item.call.trim()) throw new Error(at + "：call 需要调用目标");
      if (branch.action) throw new Error(at + "：命令路径重复");
      branch.action = { target: item.call, syntax, spec: item };
      targets.add(item.call);
      if (item.commands === undefined) return;
    }
    if (syntax) throw new Error(at + "：带参数的签名需要 call");
    if (branch.group) throw new Error(at + "：命令组重复");
    branch.group = item;
    const commands = item.commands === undefined
      ? Object.fromEntries(Object.entries(item).filter(([key]) => isInlineCommand(key))) : item.commands;
    if (!record(commands) || !Object.keys(commands).length) throw new Error(at + "：commands 需要命令表");
    for (const [signature, child] of Object.entries(commands)) {
      let dest = branch;
      const { words, syntax } = commandPath(signature, at);
      for (const literal of words) {
        let next = dest.children.get(literal);
        if (!next) {
          next = { children: new Map() };
          dest.children.set(literal, next);
        }
        dest = next;
      }
      add(dest, child, at + " " + signature, syntax);
    }
  }
  add(root, spec, at, "");

  function compile(branch: Branch, parent: Scope, at: string, word = ""): Node {
    const { group, action } = branch;
    const scope = group ? parameters(at, parent, group) : parent;
    // 同一级可以同时有分组和默认签名。默认签名的选项不能向子命令扩散。
    const node: Node = {
      word, description: "", help: [], examples: [], aliases: [], children: new Map(), groupOptions: scope.options, scope,
    };
    if (action) {
      const { target, syntax, spec } = action;
      const argv = spec.argv === true;
      node.scope = parameters(at, scope, spec === group ? {} : spec, syntax);
      node.scope.stopAtPositional = spec.stopAtPositional === true;
      if (argv && (node.scope.positional.length || node.scope.options.size || spec.positional !== undefined)) {
        throw new Error(at + "：argv: true 原样转发参数，不能同时解析位置参数或选项（含继承选项）");
      }
      if (argv && spec.inputFields !== undefined) throw new Error(at + "：argv 不能声明 inputFields");
      node.fields = inputFields(spec.inputFields, node.scope, spec.input === "file", at);
      if (spec.input === undefined) {
        node.action = { target, syntax, mode: argv ? "argv" : "parameters" };
      } else {
        const [arg] = node.scope.positional;
        if (spec.input !== "file" || !arg?.required || arg.many || node.scope.positional.length !== 1 ||
            [...node.scope.options.values()].some(option => option.type !== "string" || !node.fields?.has(option.field))) {
          throw new Error(at + "：input: file 只接受一个必填路径，附加选项需在 inputFields 声明字符串字段");
        }
        node.action = { target, syntax, mode: "file", field: arg.field };
      }
    }
    for (const [key, child] of branch.children) {
      const sub = compile(child, scope, at + " " + key, key);
      for (const word of [key, ...sub.aliases]) {
        if (!word || /^-|\s/.test(word) || node.children.has(word)) throw new Error(at + "：无效或重复的命令名 " + word);
        node.children.set(word, sub);
      }
    }
    for (const info of new Set([group, action?.spec])) {
      if (!info) continue;
      node.origin ??= info[commandOrigin];
      const { description = "" } = info;
      if (typeof description !== "string") throw new Error(at + "：description 需要文本");
      if (!node.description) node.description = description;
      else if (description) node.help.push(description);
      node.help.push(...strings(info.help, at + " help"));
      if (official) {
        if (info.example !== undefined) throw new Error(at + ".example：随版声明请改用 examples 数组");
        if (info.examples !== undefined && !Array.isArray(info.examples)) throw new Error(at + ".examples：需要示例数组");
        if (action && Array.isArray(info.examples)) {
          const index = info.examples.findIndex(value => typeof value === "string");
          if (index !== -1) throw new Error(at + ".examples[" + index + "]：可调用命令需要参数对象");
        }
      }
      node.examples.push(...examples(node, info, at));
      node.aliases.push(...strings(info.aliases ?? info.alias, at + " aliases"));
    }
    return node;
  }
  const scope = { options: new Map<string, Option>(), positional: [], exclusive: [], output: undefined };
  return { root: compile(root, scope, at), targets: [...targets] };
}

export function commandTargets(spec: unknown, at?: string): string[] {
  return tree(spec, at).targets;
}

export function checkCommandExamples(spec: Declaration, at: string) {
  const inputs = new Map<string, { input: Json; at: string }[]>();
  function collect(node: Node, location: string) {
    const action = node.action;
    if (action && action.mode !== "file") {
      for (const [index, sample] of node.examples.entries()) {
        if (typeof sample === "string") continue;
        const input = action.mode === "argv" ? { args: sample.args }
          : commandLine(sample.args).parse(node.scope, action.syntax);
        if (!input) continue;
        const group = inputs.get(action.target) ?? [];
        group.push({ input, at: location + ".examples[" + index + "]" });
        inputs.set(action.target, group);
      }
    }
    for (const child of new Set(node.children.values())) collect(child, location + "." + child.word);
  }
  collect(tree(spec, at, true).root, at);
  return inputs;
}

function usage(path: string, node: Node) {
  const lines = [];
  if (node.children.size) lines.push(path + " <子命令> [选项]");
  if (node.action?.mode === "argv") lines.push(path + " [参数...]");
  else if (node.action && node.scope.stopAtPositional) lines.push((path + " [选项] " + node.action.syntax).trimEnd());
  else if (node.action) lines.push([path, node.action.syntax, "[选项]"].filter(Boolean).join(" "));
  return "用法：" + lines.join("\n      ");
}

// 未写占位符的示例相对声明它的根。挂载时只移动这个相对位置。
export function exampleTemplate(text: string, name: string, root = "{cli}") {
  if (!text.trim() || /\{(?:name|cli)\}/.test(text) || /^jr(?:\s|$)/.test(text)) return text;
  if (text === name || text.startsWith(name + " ")) return (root + text.slice(name.length)).trimStart();
  return root ? root + " " + text : text;
}

export function commandText(text: string, name: string, cli: string) {
  return text.replace(/\{(?:name|cli)\}/g, token => token === "{cli}" ? cli : name);
}

function displayExample(example: Example, name: string, root: string, path: string, cli: boolean) {
  if (typeof example === "string") return commandText(exampleTemplate(example, name, root), name, path);
  return cli ? [path, ...example.args.map(quoteArg)].join(" ") : example.input;
}

// 与 --help 共用已校验的签名、有效选项、别名和示例。不把 call 短键、模块路径交给查询方。
export function describeCommand(spec: Declaration, name: string, root: string, path: string[]) {
  let node = tree(spec, name).root;
  let origin = node.origin;
  const declaredPath: string[] = [];
  for (const word of path) {
    const sub = node.children.get(word);
    if (!sub) throw new Error(name + " " + path.join(" ") + "：找不到子命令 " + word);
    declaredPath.push(sub.word);
    node = sub;
    if (node.origin) {
      origin = node.origin;
      declaredPath.length = 0;
    }
  }
  const invocation = [root, ...path.map(quoteArg)].join(" ");
  const { action, aliases, description, scope } = node;
  const render = (example: Example) => displayExample(example, name, root, invocation, false);
  const examples = node.hasExamples ? node.examples.map(render) : undefined;
  const commands = Array.from(new Set(node.children.values()), ({ word: name, aliases, description }) => ({ name, aliases, description }));
  return {
    invocation, path, aliases, description, commands,
    declaration: origin && { ...origin, path: declaredPath },
    help: node.help.length ? commandText(node.help.join("\n"), name, invocation) : undefined,
    examples, example: node.example === undefined ? examples?.[0] : render(node.example),
    ...(node.fields && { inputFields: Object.fromEntries(node.fields) }),
    mode: action?.mode, syntax: action?.syntax, output: scope.output,
    positional: scope.positional, options: Object.fromEntries(scope.options),
    exclusive: scope.exclusive, stopAtPositional: scope.stopAtPositional,
  };
}

function help(name: string, root: string, path: string, node: Node, cliHelp: boolean) {
  const expand = (text: string) => commandText(text, name, path);
  const lines = [usage(path, node), node.description, ...node.help.map(text => expand(text).trimEnd())].filter(Boolean);
  if (node.action?.mode === "file") lines.push("输入：YAML 或 JSON 文件，- 从标准输入读取。");
  if (node.fields?.size) {
    lines.push("输入字段：" + [...node.fields].map(([field, kind]) => field + ": " + kind).join("，"));
  }
  if (node.aliases.length) lines.push("别名：" + node.aliases.join("、"));
  if (node.children.size) {
    lines.push("", "子命令：");
    for (const [key, sub] of node.children) {
      if (sub.aliases.includes(key)) continue;
      const aliases = sub.aliases.length ? "（别名：" + sub.aliases.join("、") + "）" : "";
      const syntax = sub.action?.syntax ? " " + sub.action.syntax : "";
      lines.push(("  " + key + aliases + syntax + "  " + sub.description).trimEnd());
    }
    const [first] = node.children.keys();
    lines.push("逐级查看：" + path + " <子命令> --help（如 " + path + " " + quoteArg(first) + " --help）");
  }
  lines.push("", "选项：", ...optionHelp(node.scope));
  if (!cliHelp && node.examples.some(example => typeof example !== "string")) {
    lines.push("  --help=cli  将参数示例显示为完整命令行");
  }
  if (node.examples.length) lines.push("", "示例：");
  for (const example of node.examples) {
    const value = displayExample(example, name, root, path, cliHelp);
    lines.push("  " + (typeof value === "string" ? value : JSON.stringify(value)));
  }
  return lines.join("\n") + "\n";
}

function locate(name: string, node: Node, args: string[]) {
  let path = name;
  const line = commandLine(args);
  while (node.children.size) {
    const match = line.select(node.children, node.action?.mode === "argv" ? undefined : node.scope.options);
    if (!match) break;
    // 命令词之前的选项必须沿用分组的类型和目标字段。
    for (const key of match.options) {
      const group = node.groupOptions.get(key);
      const before = node.scope.options.get(key);
      const after = match.child.scope.options.get(key);
      if (!group || before?.type !== group.type || after?.type !== group.type ||
          before.field !== group.field || after.field !== group.field) {
        throw new Error("--" + key + " 不能传给子命令 " + match.word);
      }
    }
    node = match.child;
    path += " " + quoteArg(match.word);
  }
  return { node, path, line };
}

export async function runCommand(
  name: string, spec: unknown, args: string[], invoke: (target: string, input: Json) => Promise<unknown>,
  cli = name, readInput?: (file: string, stdin: Stdin) => Promise<Json>,
  { cwd = process.cwd(), stdin = { open: () => process.stdin } }: { cwd?: string; stdin?: Stdin } = {},
): Promise<Terminal> {
  try {
    const { node, path, line } = locate(cli, tree(spec).root, args);
    const { action } = node;
    const show = () => success(help(name, cli, path, node, line.cliHelp));
    if (line.empty && node.children.size) return show();
    let input: Input | undefined;
    if (action?.mode === "argv") {
      const rest = line.rest();
      if (rest) input = { args: rest };
    } else {
      input = line.parse(node.scope, usage(path, node), action ? undefined : path);
    }
    if (!action || !input) return show();
    return invocation.run({ ...invocation.getStore(), command: path }, () => execute(node.scope.output, async () => {
      if (!node.fields && action.mode !== "file") return invoke(action.target, input);
      return invokeWithInputs(input, node.fields, action.mode === "file" ? action.field : undefined, readInput,
        value => invoke(action.target, value), cwd, stdin);
    }));
  } catch (error) {
    return failure(error, 2);
  }
}
