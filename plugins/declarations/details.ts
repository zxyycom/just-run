import { entryDocumentation, type ManifestInput } from "./documentation.ts";
import type { Json } from "@just-run/contracts";
import type { Entry as LocalEntry } from "./discovery.ts";
import type { publishedEntries } from "./describe.ts";

type Entry = LocalEntry | ReturnType<typeof publishedEntries>[number];

export function summary(item: Entry) {
  const { kind, name, provider, version, description, requiredRuntime: runtime } = item;
  return { kind, name, provider, version, description, ...(runtime && { runtime }), ...("source" in item ? { source: item.source } : {}) };
}

// 兼容字段只用于查询，不能把合成的首项反写到新清单。
export function samples({ example, examples }: { example?: Json; examples?: Json[] }) {
  return {
    example: example === undefined ? examples?.[0] : example,
    examples: examples ?? (example === undefined ? undefined : [example]),
  };
}

export function identity(item: Entry) {
  const { name, provider, version, defaultAction } = item;
  const declaration = { provider, version, name: "declaredName" in item ? item.declaredName ?? name : name };
  return {
    ...summary(item), declaration, defaultAction, defaultCli: "defaultCli" in item ? item.defaultCli : undefined,
  };
}

export function reading(item: Entry, manifest?: ManifestInput) {
  if ("spec" in item) return entryDocumentation(item.spec);
  return entryDocumentation(item, item.manifest ? {
    file: item.manifest, kind: item.kind, name: item.declaredName ?? item.name, version: item.version, manifest,
  } : undefined);
}

export async function describeAction(
  item: Extract<LocalEntry, { kind: "action" }> | ReturnType<typeof publishedEntries>[number], manifest?: ManifestInput,
) {
  const { name, help } = item;
  const { example, examples } = samples(item);
  const contract = "spec" in item ? item.spec : item;
  const { schema, resultSchema, callbacks, slots, opaque, readOnly, uses } = contract;
  return {
    ...identity(item), help, examples, example: typeof example === "string" ? example.replaceAll("{name}", () => name) : example,
    schema, resultSchema, callbacks, slots, opaque, readOnly, uses, ...await reading(item, manifest),
  };
}
