import { commandInvocation } from "@just-run/cli/invocation";
import { commandManifest, commandText, describeCommand, type Declaration } from "@just-run/cli/tree";
import { entryInfo } from "@just-run/sources/metadata";
import type { Pin } from "@just-run/sources/release";
import { entryDocumentation, type ManifestInput } from "./documentation.ts";
import type { FullManifest } from "./manifest.ts";
import { describeAction, identity, reading, samples, summary } from "./details.ts";
export { samples, summary };
import type { Entry as DiscoveredEntry } from "./discovery.ts";

// 源中只有发行清单；不读取制品，不把外置 Schema 当成本地路径。
export function publishedEntries(pin: Pin) {
  const { name: provider, version, defaultAction, runtime } = pin;
  const source = pin.sourceName ?? pin.source;
  const entries = [];
  for (const group of ["actions", "cli"] as const) {
    const kind = group === "actions" ? "action" : "cli";
    for (const [name, value] of Object.entries(pin.exports[group] ?? {})) {
      const spec: Record<string, unknown> = typeof value === "string" ? {} : value;
      const info = entryInfo(spec, "exports." + group + "." + name);
      entries.push({ name, kind, provider, version, defaultAction, source, ...(runtime && { requiredRuntime: runtime }), ...info, spec } as const);
    }
  }
  return entries;
}

type Entry = DiscoveredEntry | ReturnType<typeof publishedEntries>[number];

export function manifestDetails(item: FullManifest | Pin) {
  const { defaultAction, runtime } = item;
  const local = "doc" in item;
  const { example, examples, defaultService } = local ? item.doc : item;
  return {
    runtime, defaultAction, defaultCli: local ? item.defaultCli : undefined, defaultService,
    ...samples({ example, examples: Array.isArray(examples) ? examples : undefined }),
  };
}

// 只投影公开字段。模块、绑定、调用短键和源码路径不属于公共描述。
export async function describe(item: Entry, context: {
  root: string; defaultCli?: string; version?: string; path?: string[]; manifest?: ManifestInput;
  artifact?: { root: string; tree: Declaration; resources: string[]; pin?: Pin };
}) {
  if (item.kind === "action") return describeAction(item, context.manifest);
  const { name, provider, version, help } = item;
  const { example, examples } = samples(item);
  const base = identity(item);
  const invocation = name === context.defaultCli ? context.root : commandInvocation(context.root, name, context.version);
  const expand = (value: unknown) => typeof value === "string" ? commandText(value, name, invocation) : value;
  const path = context.path ?? [];
  const tree = context.artifact?.tree ?? ("tree" in item ? item.tree : undefined);
  if (tree) {
    const { docs, ...node } = describeCommand(tree, name, invocation, path);
    const file = docs?.[commandManifest];
    const location = context.artifact ?? (file ? { file, kind: "cli" as const, name, version, manifest: context.manifest } : undefined);
    return {
      ...base, ...node, declaration: node.declaration ?? base.declaration,
      ...(docs && await entryDocumentation(docs, location)),
      description: node.description || (path.length ? "" : item.description),
      ...(!path.length && !node.examples ? { example: expand(example), examples: examples?.map(expand) } : {}),
    };
  }
  if (path.length) throw new Error(provider + "@" + version + " " + name + "：未提供结构化命令树，不能查询 "
    + path.join(" ") + "；请用 " + invocation + " --help，或安装带公开描述的版本");
  return { ...base, ...await reading(item, context.manifest), invocation, help: expand(help),
    example: expand(example), examples: examples?.map(expand) };
}
