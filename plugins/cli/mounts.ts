import type { SettingsSource } from "@just-run/contracts";
import { child, isStringArray } from "@just-run/contracts/values";
import { record } from "./command.ts";
import { quoteArg } from "./invocation.ts";
import { commandPath, isInlineCommand } from "./syntax.ts";
import { commandManifest, commandOrigin, commandDescription, exampleTemplate, type Declaration as Spec } from "./tree.ts";
export { commandTarget } from "./command-target.ts";

export type CommandBinding = { manifest: string; version: string; target: string; alias?: string };
export type CommandTree = { tree: Spec; targets: Map<string, CommandBinding> };
type Capabilities = { value: unknown; path: string };
type Dependency = { name: string; settings?: SettingsSource; capabilities?: Capabilities } & (CommandTree | { tree?: never; targets?: never });
export type CommandImports = Map<string, { error: unknown } | {
  entries: Dependency[];
  internal(pointer: string): Dependency;
}>;

// 定向查找与完整展开共用同一套挂载语法。显式 call 的值不是挂载。
export function commandReference(value: unknown) {
  if (typeof value !== "string" || value.startsWith("$")) return;
  const match = /^([^#]+)#(cli\/|\/defs\/)(.*)$/.exec(value);
  if (!match) return;
  const [, alias, kind, key] = match;
  return kind === "cli/" ? { alias, name: key } : { alias, pointer: "#/defs/" + key };
}

// 只有命令表和子命令值解释挂载；call、选项、帮助与普通数据不参与查找。
export function mountCommands(
  { file: manifest, name: provider, version, cli, settings: localSettings, sourcePath }: {
    file: string; name: string; version: string; cli: Spec; settings?: SettingsSource; sourcePath?: (pointer: string) => string;
  },
  imports: CommandImports,
) {
  const at = manifest + " exports.cli";
  const indexes = new Map<Dependency[], Map<string, Dependency>>();
  function named(entries: Dependency[], name: string) {
    let index = indexes.get(entries);
    if (!index) {
      index = new Map();
      // 点名取首次匹配；整组仍按原表枚举，不能让索引吞掉重名冲突。
      for (const item of entries) {
        const key = item.name;
        if (!index.has(key)) index.set(key, item);
      }
      indexes.set(entries, index);
    }
    return index.get(name);
  }

  function commands(alias: string) {
    const entries = imports.get(alias);
    if (!entries) throw new Error(at + "：未声明项目依赖 " + alias);
    if ("error" in entries) throw entries.error;
    return entries;
  }

  function* entries(value: unknown, pointer?: string): Generator<[string, unknown, string?]> {
    if (typeof value === "string" && value.endsWith("#cli")) {
      for (const item of commands(value.slice(0, -4)).entries) yield [item.name, value + "/" + item.name];
    } else if (record(value) && Array.isArray(value.$merge)) {
      for (const [i, part] of value.$merge.entries()) yield* entries(part, pointer && pointer + "/$merge/" + i);
    } else if (record(value)) {
      for (const [key, item] of Object.entries(value)) yield [key, item, pointer && child(pointer, key)];
    } else {
      throw new Error(at + "：需要命令表或 别名#cli");
    }
  }

  function capability(spec: Spec, pointer?: string) {
    if (sourcePath && pointer && spec.capabilities !== undefined) {
      return { value: spec.capabilities, path: sourcePath(pointer + "/capabilities") };
    }
  }

  function expand(name: string, value: unknown, pointer?: string) {
    const targets = new Map<string, CommandBinding>();
    let settings = localSettings;
    let capabilities: Capabilities | undefined;
    type Mount = { alias: string; command: CommandTree & { name: string }; prefix: string };
    function visit(raw: unknown, path: string, pointer?: string, mount?: Mount): Spec {
      const item = typeof raw === "string" ? { call: raw } : raw;
      if (!record(item)) throw new Error(at + "." + name + path + "：需要命令或调用目标");
      const result = { ...item };
      if (typeof item.call === "string" && item.call.trim()) {
        const ref = !mount && commandReference(raw);
        if (ref) {
          const { alias } = ref;
          const source = commands(alias);
          const command = ref.pointer === undefined
            ? named(source.entries, ref.name) : source.internal(ref.pointer);
          if (!command) throw new Error(at + "." + name + path + "：找不到命令 " + raw);
          if (!command.tree) throw new Error(at + "." + name + path + "：" + raw + " 不是结构化命令树");
          // 只有导出项自身是挂载引用时才沿用原提供方的设置；嵌入子命令不改变根的归属。
          if (raw === value) settings = command.settings;
          if (!path) capabilities ??= command.capabilities;
          const subtree = visit(command.tree, path, undefined, { alias, command, prefix: path });
          const origin = command.tree[commandOrigin];
          if (origin) subtree[commandOrigin] = { ...origin, alias };
          return subtree;
        }
        const binding: CommandBinding | undefined = mount
          ? mount.command.targets.get(item.call) : { manifest, version, target: item.call };
        if (!binding) throw new Error(at + "." + name + path + "：缺少调用绑定");
        // 仅短键随树写入制品；不同项目可以有同名私有动作和相同的相对路径。
        const key = String(targets.size);
        targets.set(key, mount ? { ...binding, alias: mount.alias } : binding);
        result.call = key;
      }
      if (mount) {
        for (const field of ["help", "examples", "example"]) {
          const rebase = (text: unknown) => {
            if (typeof text !== "string") return text;
            const template = field === "help" ? text : exampleTemplate(text, mount.command.name, mount.prefix.trimStart());
            return template.replaceAll("{name}", () => "{name}" + mount.prefix);
          };
          const value = item[field];
          if (value !== undefined) result[field] = Array.isArray(value) ? value.map(rebase) : rebase(value);
        }
      }
      // 只有根及其默认签名没有字面路径。组声明优先；简写组里的 capabilities 是命令名。
      if (item.commands !== undefined || item.call !== undefined) capabilities ??= capability(item, pointer);
      if (item.commands === undefined && item.call !== undefined) return result;
      const children = new Map<string, Spec>();
      const table = item.commands === undefined
        ? Object.fromEntries(Object.entries(item).filter(([key]) => isInlineCommand(key))) : item.commands;
      const tablePath = item.commands === undefined ? pointer : pointer && pointer + "/commands";
      for (const [signature, child, site] of entries(table, tablePath)) {
        if (children.has(signature)) throw new Error(at + "." + name + path + "：命令名称冲突 " + signature);
        const { words } = commandPath(signature, at);
        const subpath = words.length ? path + " " + words.map(quoteArg).join(" ") : path;
        children.set(signature, visit(child, subpath, subpath ? undefined : site, mount));
        if (item.commands === undefined) delete result[signature];
      }
      result.commands = Object.fromEntries(children);
      return result;
    }
    const tree = visit(value, "", pointer);
    // 发现阶段定位到原清单和导出名，不等到执行时才发现签名或示例有误。
    const description = commandDescription(tree, at + "." + name);
    // 只归一化文本模板；兼容的单条示例由查询边界选取，不反写进命令树。
    const template = (value: unknown) => typeof value === "string" ? exampleTemplate(value, name) : value;
    const examples = typeof tree.examples === "string" ? [tree.examples] : tree.examples;
    const templates = Array.isArray(examples) ? examples.map(template) : undefined;
    const spec: Spec = {
      ...tree,
      [commandManifest]: tree[commandManifest] ?? manifest,
      examples: templates ?? tree.examples,
      help: isStringArray(tree.help) ? tree.help.join("\n") : tree.help,
      example: template(tree.example),
    };
    // 同一棵树可以多个名字共用一个文件，来源不参与制品内容比较。
    Object.defineProperty(spec, commandOrigin, { value: tree[commandOrigin] ?? { provider, name, version }, enumerable: false });
    return { name, spec, targets, settings, description, capabilities };
  }

  function* declarations(): Generator<{
    name: string; spec: Spec; targets?: CommandTree["targets"]; settings?: SettingsSource;
    description?: string; capabilities?: Capabilities;
  }> {
    // 顶层按命令词发现。将参数留给当前层默认调用，改名或整组嵌入时无需重建签名。
    for (const [signature, value, pointer] of entries(cli, sourcePath && "/exports/cli")) {
      const { words, syntax } = commandPath(signature, at);
      const [name, ...tail] = words;
      if (!name) throw new Error(at + "：缺少导出命令名 " + signature);
      if (tail.length) {
        const child = [...tail, syntax].join(" ").trimEnd();
        yield expand(name, { commands: { [child]: value } });
      } else if (syntax) {
        const item = typeof value === "string" ? { call: value } : value;
        if (!record(item) || !item.call || "commands" in item) throw new Error(at + "." + signature + "：带参数的签名需要 call");
        const { call, argv, stopAtPositional, ...group } = item;
        yield expand(name, { ...group, commands: { [syntax]: { call, argv, stopAtPositional } } }, pointer);
      } else if (typeof value === "string" && !value.startsWith("$") && !/#(?:cli|\/defs)\//.test(value)) {
        yield { name, spec: { module: value }, settings: localSettings };
      } else if (record(value) && ("module" in value || "native" in value)) {
        yield { name, spec: value, settings: localSettings, capabilities: capability(value, pointer) };
      } else {
        yield expand(name, value, pointer);
      }
    }
  }
  return { declarations, expand };
}
