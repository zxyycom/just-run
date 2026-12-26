import { dirname } from "node:path";
import { child, plainObject, type Json } from "@just-run/contracts";
import { entrySummaries } from "@just-run/declarations/discovery";
import { expandFields } from "@just-run/dsl";
import { readDocument } from "@just-run/dsl/document";
import { readDependencies } from "@just-run/sources/dependencies";
import { browseSource, selectDependency, type ResolvedDependency } from "@just-run/sources/resolve";
import { capabilityMatcher, mergeCapabilities } from "./matching.ts";

type Query = {
  from?: string; version?: string; kind?: "action" | "cli"; text?: string;
  match?: unknown; status?: unknown; capabilities?: unknown;
};
type Source = { file: string; doc: Json };
type Layer = { value: unknown; path: string };

function capabilities({ file, doc }: Source): Layer {
  return { value: expandFields(doc, file, ["capabilities"]).capabilities, path: file + "#/capabilities" };
}

function field({ value, path }: Layer, name: string): Layer {
  if (value !== undefined && !plainObject(value)) throw new Error(path + "：需要对象");
  return { value: value && Object.hasOwn(value, name) ? value[name] : undefined, path: child(path, name) };
}

// 每个别名独立选择提供方和生效表，配置不能把私有或未交付的名字变成入口。
export async function searchEntries(query: Query, owner?: Source & { global: boolean }) {
  const select = capabilityMatcher(query.match, query.status);
  const { from, version, kind, text } = query;
  const refs = owner && (await readDependencies(owner.file, owner.doc)).refs;
  if (from && (!refs || !Object.hasOwn(refs, from))) throw new Error("--from 找不到项目依赖：" + from);
  if (!owner || !refs) return [];
  const environment = owner.global ? { global: true } : { in: dirname(owner.file) };
  const direct = query.capabilities === undefined ? undefined : { value: query.capabilities, path: "/capabilities" };
  const local = direct ?? capabilities(owner);

  async function collect(source: Source | ResolvedDependency, alias?: string, find?: ReturnType<typeof browseSource>) {
    if (source.doc === undefined) source = { file: source.file, doc: await readDocument(source.file) };
    const { file, projectVersion, entries } = await entrySummaries(source.file, source.doc, kind, undefined, find);
    const layers = alias && !direct ? [capabilities(source), field(field(local, "from"), alias)] : [local];
    const results = [];
    for (const entry of entries) {
      const { kind, name, provider, description } = entry;
      if (text && !name.includes(text) && !description.includes(text)) continue;
      const sources: string[] = [];
      let groups: unknown;
      for (const layer of layers) {
        const { value, path } = field(field(layer, kind === "action" ? "actions" : "cli"), name);
        if (value === undefined) continue;
        sources.push(path);
        groups = mergeCapabilities(groups, value);
      }
      const match = select(groups, sources.join(" + "));
      if (!match) continue;
      const show = {
        ...environment, ...(alias && { from: alias }), ...(version && { version }), kind, name,
        expected: { file, provider, projectVersion, version: entry.version },
      };
      results.push({ ...entry, ...(alias && { alias }), file, projectVersion, ...match, sources, show });
    }
    return results;
  }

  if (from) return collect(await selectDependency(owner.file, from, refs[from], version, "browse"), from);
  // 本层挂载或判重已选过的直接别名，不再换一份锁或提供方清单。
  const find = browseSource(owner.file);
  const selected = new Map<string, ReturnType<typeof find>>();
  const results = await collect(owner, undefined, (alias, ref, version) => {
    const source = find(alias, ref, version);
    selected.set(alias, source);
    return source;
  });
  for (const alias of Object.keys(refs)) {
    const source = await (selected.get(alias) ?? find(alias, refs[alias]));
    if (!source) continue;
    for (const row of await collect(source, alias)) results.push(row);
  }
  return results;
}
