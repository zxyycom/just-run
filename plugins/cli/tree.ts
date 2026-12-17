import {
  commandLine, execute, failure, option, optionHelp, record, success, validate,
  type Input, type Option, type Output, type Parameters, type Terminal,
} from "./command.ts";

type Declaration = Record<string, unknown>;
type Scope = Parameters & { output: Output };
type Node = {
  description: string;
  help: string[];
  examples: string[];
  aliases: string[];
  children: Map<string, Node>;
  groupOptions: Map<string, Option>;
  scope: Scope;
  action?: { target: string; syntax: string; argv: boolean };
};

function strings(value: unknown, at: string): string[] {
  if (value === undefined) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every(item => typeof item === "string")) return value;
  throw new Error(at + "：需要文本或文本数组");
}

function camel(key: string) {
  return key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

// [--out-dir <路径>] 的占位符用于帮助，字段名取自选项或显式 field。
function parameters(at: string, parent: Scope, spec: Declaration, syntax = ""): Scope {
  const { options: named = {}, output = parent.output, exclusive = [] } = spec;
  if (!record(named)) throw new Error(at + "：options 需要选项表");
  if (output !== undefined && output !== "terminal" && output !== "json") {
    throw new Error(at + "：output 需要 terminal 或 json");
  }
  if (!Array.isArray(exclusive) || !exclusive.every(key => typeof key === "string")) {
    throw new Error(at + "：exclusive 需要选项名数组");
  }
  const options = new Map(parent.options);
  const positional: Parameters["positional"] = [];
  const groups = exclusive.length ? [...parent.exclusive, exclusive] : parent.exclusive;
  for (const [key, value] of Object.entries(named)) {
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
  validate(at, scope);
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
  while (parts.length && !/^[<\[-]/.test(parts[0])) {
    const literal = parts.shift()!;
    if (/[<>\[\]]/.test(literal)) throw new Error(at + "：无效命令 " + literal);
    words.push(literal);
  }
  return { words, syntax: parts.join(" ") };
}

function tree(spec: unknown) {
  const targets = new Set<string>();
  const root: Branch = { children: new Map() };
  function add(branch: Branch, value: unknown, at: string, syntax: string) {
    const item = typeof value === "string" ? { call: value } : value;
    if (!record(item)) throw new Error(at + "：需要命令或调用目标");
    if (branch === root && ("alias" in item || "aliases" in item)) {
      throw new Error(at + "：根命令不支持 alias 或 aliases，请在 exports.cli 下声明命令名，别名仅用于子命令");
    }
    if (item.argv !== undefined && typeof item.argv !== "boolean") throw new Error(at + "：argv 需要布尔值");
    if (item.argv && item.call === undefined) throw new Error(at + "：argv: true 需要 call");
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
  add(root, spec, "cli", "");

  function compile(branch: Branch, parent: Scope, at: string): Node {
    const { group, action } = branch;
    const scope = group ? parameters(at, parent, group) : parent;
    // 同一级可以同时有分组和默认签名。默认签名的选项不能向子命令扩散。
    const node: Node = {
      description: "", help: [], examples: [], aliases: [], children: new Map(), groupOptions: scope.options, scope,
    };
    if (action) {
      const { target, syntax, spec } = action;
      const argv = spec.argv === true;
      node.scope = parameters(at, scope, spec === group ? {} : spec, syntax);
      node.scope.stopAtPositional = spec.stopAtPositional === true;
      if (argv && (node.scope.positional.length || node.scope.options.size || spec.positional !== undefined)) {
        throw new Error(at + "：argv: true 原样转发参数，不能同时解析位置参数或选项（含继承选项）");
      }
      node.action = { target, syntax, argv };
    }
    for (const info of new Set([group, action?.spec])) {
      if (!info) continue;
      const { description = "" } = info;
      if (typeof description !== "string") throw new Error(at + "：description 需要文本");
      if (!node.description) node.description = description;
      else if (description) node.help.push(description);
      node.help.push(...strings(info.help, at + " help"));
      node.examples.push(...strings(info.examples ?? info.example, at + " examples"));
      node.aliases.push(...strings(info.aliases ?? info.alias, at + " aliases"));
    }
    for (const [key, child] of branch.children) {
      const sub = compile(child, scope, at + " " + key);
      for (const word of [key, ...sub.aliases]) {
        if (!word || /^-|\s/.test(word) || node.children.has(word)) throw new Error(at + "：无效或重复的命令名 " + word);
        node.children.set(word, sub);
      }
    }
    return node;
  }
  const scope = { options: new Map<string, Option>(), positional: [], exclusive: [], output: undefined };
  return { root: compile(root, scope, "cli"), targets: [...targets] };
}

export function commandTargets(spec: unknown): string[] {
  return tree(spec).targets;
}

function usage(path: string, node: Node) {
  const lines = [];
  if (node.children.size) lines.push(path + " <子命令> [选项]");
  if (node.action?.argv) lines.push(path + " [参数...]");
  else if (node.action && node.scope.stopAtPositional) lines.push((path + " [选项] " + node.action.syntax).trimEnd());
  else if (node.action) lines.push([path, node.action.syntax, "[选项]"].filter(Boolean).join(" "));
  return "用法：" + lines.join("\n      ");
}

// 发现和发行时依赖别名尚未确定，留到展示时再替换根名。
export function exampleTemplate(text: string, name?: string) {
  if (!text.trim() || text.includes("{name}") || /^jr(?:\s|$)/.test(text)) return text;
  if (name && (text === name || text.startsWith(name + " "))) return "{name}" + text.slice(name.length);
  return "{name} " + text;
}

function help(name: string, path: string, node: Node) {
  const expand = (text: string) => text.replaceAll("{name}", () => name);
  const lines = [usage(path, node), node.description, ...node.help.map(text => expand(text).trimEnd())].filter(Boolean);
  if (node.aliases.length) lines.push("别名：" + node.aliases.join("、"));
  if (node.children.size) {
    lines.push("", "子命令：");
    for (const [key, sub] of node.children) {
      if (sub.aliases.includes(key)) continue;
      const aliases = sub.aliases.length ? "（别名：" + sub.aliases.join("、") + "）" : "";
      const syntax = sub.action?.syntax ? " " + sub.action.syntax : "";
      lines.push(("  " + key + aliases + syntax + "  " + sub.description).trimEnd());
    }
    lines.push("逐级查看：" + path + " <子命令> --help（如 " + path + " " + node.children.keys().next().value + " --help）");
  }
  lines.push("", "选项：", ...optionHelp(node.scope));
  if (node.examples.length) lines.push("", "示例：");
  for (const text of node.examples) lines.push("  " + expand(exampleTemplate(text, name)));
  return lines.join("\n") + "\n";
}

function locate(name: string, node: Node, args: string[]) {
  let path = name;
  const line = commandLine(args);
  while (node.children.size) {
    const match = line.select(node.children, node.action?.argv ? undefined : node.scope.options);
    if (!match) break;
    // 只有分组选项能跨过命令词；中途移除或改型后，下层不能重新解释前置值。
    for (const key of match.options) {
      const type = node.groupOptions.get(key)?.type;
      if (!type || type !== node.scope.options.get(key)?.type || type !== match.child.scope.options.get(key)?.type) {
        throw new Error("--" + key + " 不能传给子命令 " + match.word);
      }
    }
    node = match.child;
    path += " " + match.word;
  }
  return { node, path, line };
}

export async function runCommand(
  name: string, spec: unknown, args: string[], invoke: (target: string, input: Input) => Promise<unknown>,
): Promise<Terminal> {
  try {
    const { node, path, line } = locate(name, tree(spec).root, args);
    const { action } = node;
    const show = () => success(help(name, path, node));
    if (line.empty && node.children.size) return show();
    if (action?.argv) {
      const rest = line.rest();
      if (!rest) return show();
      return execute(node.scope.output, () => invoke(action.target, { args: rest }));
    }
    const input = line.parse(node.scope, usage(path, node), action ? undefined : path);
    if (!action || !input) return show();
    return execute(node.scope.output, () => invoke(action.target, input));
  } catch (error) {
    return failure(error, 2);
  }
}
