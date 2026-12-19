import { commandInvocation } from "../cli/invocation.ts";
import { commandText, describeCommand, type Declaration } from "../cli/tree.ts";
import { entryInfo } from "../../src/config.ts";
import type { Pin } from "../../src/install-release.ts";
import type { ProjectDefinition } from "../../src/manifest.ts";
import type { Json } from "../../src/model.ts";
import type { Entry as ProjectEntry } from "../../src/project.ts";

// 源中只有发行清单；不读取制品，不把外置 Schema 当成本地路径。
export function publishedEntries(pin: Pin) {
  const { name: project, version, defaultAction, description, example, examples } = pin;
  const source = pin.sourceName ?? pin.source;
  const entries = [];
  for (const group of ["actions", "cli"] as const) {
    const kind = group === "actions" ? "action" : "cli";
    for (const [name, value] of Object.entries(pin.exports[group] ?? {})) {
      const spec: Record<string, unknown> = typeof value === "string" ? {} : value;
      const info = entryInfo(spec, { description, example, examples }, "exports." + group + "." + name);
      entries.push({ name, kind, project, version, defaultAction, source, ...info, spec } as const);
    }
  }
  return entries;
}

type Entry = ProjectEntry | ReturnType<typeof publishedEntries>[number];

export function summary(item: Entry) {
  const { kind, name, project, version, description } = item;
  return { kind, name, project, version, description, ...("source" in item ? { source: item.source } : {}) };
}

// 兼容字段只用于查询，不能把合成的首项反写到新清单。
export function samples({ example, examples }: { example?: Json; examples?: Json[] }) {
  return {
    example: example === undefined ? examples?.[0] : example,
    examples: examples ?? (example === undefined ? undefined : [example]),
  };
}

export function projectDetails(item: ProjectDefinition | Pin) {
  const { defaultAction } = item;
  const local = "doc" in item;
  const { example, examples, runtime, defaultService } = local ? item.doc : item;
  return {
    runtime, defaultAction, defaultCli: local ? item.defaultCli : undefined, defaultService,
    ...samples({ example, examples: Array.isArray(examples) ? examples : undefined }),
  };
}

// 只投影公开字段。模块、绑定、调用短键和源码路径不属于公共描述。
export function describe(item: Entry, context: {
  root: string; defaultCli?: string; version?: string; path?: string[]; descriptionTree?: Declaration;
}) {
  const { name, project, version, help, defaultAction } = item;
  const { example, examples } = samples(item);
  const declaration = { project, version, name: "declaredName" in item ? item.declaredName ?? name : name };
  const base = {
    ...summary(item), declaration, defaultAction, defaultCli: "defaultCli" in item ? item.defaultCli : undefined,
  };
  if (item.kind === "action") {
    const contract = "spec" in item ? item.spec : item;
    const { schema, resultSchema, callbacks, slots, opaque, readOnly, uses } = contract;
    return {
      ...base, help, examples, example: typeof example === "string" ? example.replaceAll("{name}", () => name) : example,
      schema, resultSchema, callbacks, slots, opaque, readOnly, uses,
    };
  }
  const invocation = name === context.defaultCli ? context.root : commandInvocation(context.root, name, context.version);
  const expand = (value: unknown) => typeof value === "string" ? commandText(value, name, invocation) : value;
  const path = context.path ?? [];
  const tree = context.descriptionTree ?? ("tree" in item ? item.tree : undefined);
  if (tree) {
    const node = describeCommand(tree, name, invocation, path);
    return {
      ...base, ...node, declaration: node.declaration ?? declaration,
      inputBase: node.mode === "file" || node.inputFields ? {
        argv: "cwd", stdin: "cwd", document: node.mode === "file" ? "fileDirectory" : undefined,
        baseDir: node.inputFields?.baseDir === "directory" ? "baseDir" : undefined,
      } : undefined,
      description: node.description || (path.length ? "" : item.description),
      ...(!path.length && !node.examples ? { example: expand(example), examples: examples?.map(expand) } : {}),
    };
  }
  if (path.length) throw new Error(project + "@" + version + " " + name + "：未提供结构化命令树，不能查询 "
    + path.join(" ") + "；请用 " + invocation + " --help，或安装带公开描述的版本");
  return { ...base, invocation, help: expand(help), example: expand(example), examples: examples?.map(expand) };
}
