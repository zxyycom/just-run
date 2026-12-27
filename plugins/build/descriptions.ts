import type { DeliveryDocumentation } from "@just-run/sources/release";
import type { FullManifest } from "@just-run/declarations/manifest";
import { aliases, checkLayerSize, digits, layers, marker, type BindingSource } from "@just-run/declarations/artifact";
import { object } from "@just-run/contracts/values";
import { commandManifest, commandOrigin, type Declaration } from "@just-run/cli/tree";
import type { TreeEntry } from "./composition.ts";

// 只遍历已选入口和展开后的命令表；文档属于声明方，不一定属于命令调用的动作。
export function documentedEntries(file: string, exported: Record<string, Record<string, unknown>>, commands: Map<string, TreeEntry>) {
  const owners = new Map<string, { spec: Declaration; at: string }[]>();
  function add(spec: Declaration, owner: string, at: string) {
    if (spec.docs === undefined) return;
    const entries = owners.get(owner) ?? [];
    entries.push({ spec, at });
    owners.set(owner, entries);
  }
  function visit(spec: Declaration, at: string) {
    add(spec, spec[commandManifest] ?? file, at);
    if (object(spec.commands)) for (const [name, child] of Object.entries(spec.commands)) {
      if (object(child)) visit(child, at + " " + name);
    }
  }
  for (const kind of ["actions", "cli"]) {
    for (const [name, spec] of Object.entries(exported[kind] ?? {})) {
      const at = "exports." + kind + "." + name;
      const tree = kind === "cli" ? commands.get(name)?.tree : undefined;
      if (object(spec)) add(spec, tree?.[commandManifest] ?? file, at);
      if (tree) visit(tree, at);
    }
  }
  return owners;
}

// 白名单投影；不复制模块、调用短键、启动参数和选项里的扩展配置。示例对象是原样的公开输入。
function fields(spec?: Declaration) {
  if (!spec) return;
  const { description, help, examples, example, aliases, alias, exclusive, output, argv, stopAtPositional } = spec;
  const options = object(spec.options) ? Object.fromEntries(Object.entries(spec.options).map(([name, value]) => {
    if (!object(value)) return [name, value];
    const { type, field, description, default: fallback } = value;
    return [name, { type, field, description, default: fallback }];
  })) : undefined;
  return { description, help, examples, example, aliases, alias, exclusive, output, options,
    docs: spec.docs, documentation: spec.docs === undefined ? undefined : spec.documentation,
    argv, stopAtPositional, call: spec.call === undefined ? undefined : "_" };
}

// 按子在前、父在后写独立注释行。UTF-8 字节定位，不让用户文本中的 JS 换行符结束注释。
export function descriptionBlock(
  definition: Pick<FullManifest, "name" | "version" | "doc" | "defaultCli" | "defaultAction">,
  entry: TreeEntry, commands: Map<string, TreeEntry>, resources: string[],
  bindings: Map<string, BindingSource>, documentation?: DeliveryDocumentation,
) {
  const lines: Buffer[] = [];
  let bytes = 0;
  const names = entry.launches?.keys() ?? [entry.name];
  const entries = Object.fromEntries(Array.from(names, key => {
    const command = commands.get(key);
    return [key, { ...command?.tree[commandOrigin], settings: command?.settings?.declaration,
      settingsProvider: command?.settings?.provider }];
  }));
  const header = { entries, provider: definition.name, version: definition.version, resources, docs: definition.doc.docs, documentation,
    defaultCli: definition.defaultCli, defaultAction: definition.defaultAction };
  function write(node: ReturnType<typeof layers>, root = false): { offset: number; size: number } {
    const { group, action, syntax } = node;
    const children = Array.from(node.children, ([name, child]) => ({
      name, aliases: aliases(child), description: child.group?.description || child.action?.description || "", ...write(child),
    }));
    const origin = root ? undefined : group?.[commandOrigin] ?? action?.[commandOrigin];
    const binding = typeof action?.call === "string" ? bindings.get(action.call) : undefined;
    const row = { ...(root ? header : {}), group: fields(group), action: group === action ? undefined : fields(action),
      syntax, origin, binding, children };
    const line = Buffer.from("//" + JSON.stringify(row).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029") + "\n");
    checkLayerSize(line.length, entry.name);
    const offset = bytes;
    lines.push(line);
    bytes += line.length;
    return { offset, size: line.length };
  }
  const { size } = write(layers(entry.tree), true);
  const fixed = (n: number) => String(n).padStart(digits, "0");
  return Buffer.concat([Buffer.from("\n"), ...lines, Buffer.from(marker + fixed(bytes) + fixed(size) + "\n")]);
}
