import { dirname } from "node:path";
import { capabilityMatcher } from "@just-run/capabilities";
import { child, plainObject, type Json } from "@just-run/contracts/values";
import { searchSummaries } from "@just-run/declarations/discovery";
import { pluginSummary } from "@just-run/declarations/manifest";
import { expandFields } from "@just-run/dsl";
import { readDocument } from "@just-run/dsl/document";
import { readDependencies } from "@just-run/sources/dependencies";
import { browseSource, selectDependency, type ResolvedDependency } from "@just-run/sources/resolve";

type Kind = "plugin" | "action" | "cli";
type Query = {
  from?: string; version?: string; kind?: Kind; text?: string;
  match?: unknown; status?: unknown; capabilities?: unknown;
};
type Source = { file: string; doc: Json };
type Layer = { value: unknown; path: string };
type Candidate = {
  kind: Kind; name: string; provider: string; version: string; description: string;
  capabilities?: Layer;
  declaration?: { file: string; name: string; provider: string; version: string };
};

function capabilities({ file, doc }: Source): Layer {
  return { value: expandFields(doc, file, ["capabilities"]).capabilities, path: file + "#/capabilities" };
}

function field({ value, path }: Layer, name: string): Layer {
  if (value !== undefined && !plainObject(value)) throw new Error(path + "：需要对象");
  return { value: value && Object.hasOwn(value, name) ? value[name] : undefined, path: child(path, name) };
}

// 使用方和旧入口表都按组名组织；只有提供方就地写的条件需要补 default。
function configured(table: Layer, { kind, name }: Candidate) {
  return kind === "plugin" ? field(table, "plugin") : field(field(table, kind === "action" ? "actions" : "cli"), name);
}

function declared(table: Layer, entry: Candidate): Layer {
  if (entry.kind !== "plugin" && !entry.capabilities) return configured(table, entry);
  const { path, value } = entry.capabilities ?? table;
  if (value === undefined) return { path, value };
  if (!plainObject(value)) throw new Error(path + "：需要对象");
  let conditions = value;
  if (entry.kind === "plugin") {
    const { actions, cli, from, ...own } = value;
    if (!Object.keys(own).length) return { path, value: undefined };
    conditions = own;
  }
  if (Object.hasOwn(conditions, "groups")) {
    if (Object.keys(conditions).length !== 1) throw new Error(path + "：groups 不能与直写条件并列");
    return { path: path + "/groups", value: conditions.groups };
  }
  return { path, value: Object.keys(conditions).length ? { default: conditions } : {} };
}

// 同一提供方可能绑定到多个别名，只复制发生合并的对象，不改写任一层。
function mergeCapabilities(provider: unknown, override: unknown): unknown {
  if (override === undefined) return provider;
  if (!plainObject(provider) || !plainObject(override)) return override;
  const merged = { ...provider, ...override };
  for (const key of Object.keys(override)) {
    if (Object.hasOwn(provider, key)) merged[key] = mergeCapabilities(provider[key], merged[key]);
  }
  return merged;
}

// 每个别名独立选择提供方和生效表，配置不能把私有或未交付的名字变成入口。
export async function searchEntries(query: Query, owner?: Source & { global: boolean }) {
  const { from, version, kind, text, match: conditions = {}, status = "match" } = query;
  if (status !== "match" && status !== "unknown" && status !== "all") {
    throw new Error("/status：需要 match、unknown 或 all");
  }
  const evaluate = capabilityMatcher(conditions);
  const refs = owner && (await readDependencies(owner.file, owner.doc)).refs;
  if (from && (!refs || !Object.hasOwn(refs, from))) throw new Error("--from 找不到项目依赖：" + from);
  if (!owner || !refs) return [];
  const environment = owner.global ? { global: true } : { in: dirname(owner.file) };
  const direct = query.capabilities === undefined ? undefined : { value: query.capabilities, path: "/capabilities" };
  const local = direct ?? capabilities(owner);

  async function collect(source: Source | ResolvedDependency, alias?: string, find?: ReturnType<typeof browseSource>) {
    const { file, doc = await readDocument(file) } = source;
    const { name, version: projectVersion, description, runtime, entries } = kind === "plugin"
      ? { ...pluginSummary(file, doc), entries: [] } : await searchSummaries(file, doc, kind, find);
    const candidates: Candidate[] = entries;
    if (!kind || kind === "plugin") {
      candidates.unshift({ kind: "plugin", name, provider: name, version: projectVersion, description });
    }
    const table = alias && !direct ? capabilities({ file, doc }) : local;
    const override = alias && !direct ? field(field(local, "from"), alias) : undefined;
    const results = [];
    for (const entry of candidates) {
      const { kind, name, provider, description, version: candidateVersion } = entry;
      if (text && !name.includes(text) && !description.includes(text)) continue;
      const base = direct ? configured(direct, entry) : declared(table, entry);
      const extra = override && configured(override, entry);
      const sources = base.value === undefined ? [] : [base.path];
      if (extra?.value !== undefined) sources.push(extra.path);
      const groups = mergeCapabilities(base.value, extra?.value);
      const match = evaluate(groups, sources.join(" + "));
      if (status !== "all" && status !== match.status) continue;
      const show = {
        ...environment, ...(alias && { from: alias }), ...(version && { version }), kind, name,
        expected: { file, provider, projectVersion, version: candidateVersion,
          ...(entry.declaration && { declaration: entry.declaration }) },
      };
      results.push({ kind, name, provider, version: candidateVersion, description, ...(runtime && { runtime }),
        ...(alias && { alias }), file, projectVersion, ...match, sources, show });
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
