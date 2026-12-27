import { child, object, jsonPointer, type Json } from "@just-run/contracts/values";

export type Fields = { has(key: string): boolean };
type Read = (fields: Fields) => Part;

type Part = {
  source: string;
  value: null | boolean | number | string | Part[] | Map<string, Part>;
  atomic?: boolean;
  deferred?: boolean;
  declarations?: Read | Part[];
  byName?: boolean;
  via?: { file: string; levels: number }[];
};

function readField(part: Part, fields: Fields): Part {
  const declarations = part.declarations;
  if (!declarations) return part;
  const result = Array.isArray(declarations)
    ? declarations.map(item => readField(item, fields)).reduce((left, right) => merge(left, right, true))
    : declarations(fields);
  if (part.via) (result.via ??= []).push(...part.via);
  return result;
}

// 未用定义和被替换的分支不会进入 collect，仍要检查延后解释的字段，但不收集引用。
function checkDiscarded(part: Part) {
  if (part.byName || part.atomic) return;
  const { value } = part;
  if (Array.isArray(value)) value.forEach(checkDiscarded);
  if (value instanceof Map) for (const item of value.values()) checkDiscarded(readField(item, value));
}

// 语法要求延后合并时，外层再合并也要保留各部分及顺序。
function pending(source: string, parts: Part[]): Part {
  return { source, value: parts, deferred: true };
}

// 对象合并可能只保留部分字段。让引用跟随各自的值；回收结果时仍指向引用处的对象。
function distributeReferences(part: Part) {
  if (!part.via || !(part.value instanceof Map)) return;
  const inherited = part.via.map(({ file, levels }) => ({ file, levels: levels + 1 }));
  for (const item of part.value.values()) (item.via ??= []).push(...inherited);
  delete part.via;
}

// 每次引用都独立展开，可以直接合入左侧；被替换的值和它的来源一起丢弃。
export function merge(left: Part, right: Part, checkDelayed = false): Part {
  if (left.declarations && right.declarations) {
    // 只追加到没有独立来源的左组，保留 a + (b + c) 的右侧分组和各自来源。
    if (!left.via && Array.isArray(left.declarations)) {
      left.declarations.push(right);
      return left;
    }
    return { source: left.source, value: null, declarations: [left, right] };
  }
  if (left.deferred && Array.isArray(left.value)) {
    left.value.push(right);
    return left;
  }
  if (left.deferred || right.deferred) return pending(left.source, [left, right]);
  if (left.atomic || right.atomic || !(left.value instanceof Map && right.value instanceof Map)) {
    if (checkDelayed) checkDiscarded(left);
    return right;
  }
  if (left.via) distributeReferences(left);
  if (right.via) distributeReferences(right);
  for (const [key, part] of right.value) {
    const prior = left.value.get(key);
    left.value.set(key, prior ? merge(prior, part, checkDelayed) : part);
  }
  return left;
}

type Document = { root: Json; file: string };

// Map 只取指定键；byName 延迟到取值时再套用子选择。undefined 按使用位置展开完整字段。
export type Selection = ReadonlyMap<string, Selection | undefined> | { byName: Selection | undefined };

type Syntax<Site> = {
  label: string;
  // 引用沿用使用处的语法。返回 undefined 表示整棵子树是原样数据，仍须计入预算。
  descend(site: Site, key: string | number, fields?: Fields): Site | undefined;
  // 子项的语法取决于同级字段时，等各分支的键合并后再解释值。
  needsSiblings?(site: Site): boolean;
  string?(value: string, site: Site, from: string): string | { ref: string };
  load?(file: string, from: string): Document;
  references?: Map<string, Set<string>>;
  opaque?(site: Site): boolean;
  // 返回子项使用的语法，同时让整个对象在合并时被整体替换。
  atomicChild?(site: Site, keys: string[], source: string): Site | undefined;
  deferMerge?(site: Site): boolean;
};

export function createExpansion<Site>(root: Record<string, Json>, syntax: Syntax<Site>) {
  const first = { root, file: "" };
  // 请求没有依赖同级字段的语法，read 已完成检查，不必再遍历被覆盖的值和未用定义。
  const checkDelayed = syntax.needsSiblings !== undefined;
  // 只记已用的定义。片段查询无需逐次遍历整张定义表。
  const used = new Set<string>();

  // 每份文档共享预算，包括重复引用、被覆盖的分支和模板的每次实例化。
  let nodes = 100_000;
  let names = nodes;
  let characters = 16 * 1024 * 1024;
  let nameCharacters = characters;
  const rootRefs = new Set<string>();

  // 字段选择跟随同一层的引用与合并；进入字段值后恢复该位置的完整语法。
  function read(
    value: Json, source: string, site: Site | undefined, selection?: Selection,
    depth = 0, doc: Document = first, resolving = rootRefs,
  ): Part {
    if (source.startsWith("/defs/") && !source.includes("/", 6)) used.add(source);
    characters -= source.length + (typeof value === "string" ? value.length : 0);
    if (site !== undefined && object(value) && typeof value.$ref === "string") characters -= value.$ref.length;
    if (--nodes < 0 || depth > 100 || characters < 0) throw new Error(source + "：" + syntax.label + "展开超限");

    function follow(ref: Json): Part {
      let next = doc;
      if (syntax.load && typeof ref === "string" && !ref.startsWith("#")) {
        const index = ref.indexOf("#");
        try {
          next = syntax.load(index < 0 ? ref : ref.slice(0, index), doc.file);
        } catch (cause) {
          throw new Error(source + "：" + (cause instanceof Error ? cause.message : "数据引用无效"), { cause });
        }
        ref = index < 0 ? "#" : ref.slice(index);
      }
      const target = jsonPointer(next.root, ref, source + (next.file ? " → " + next.file : ""));
      const key = next.file + "#" + target.source;
      if (resolving.has(key)) throw new Error(source + "：循环引用 " + key);
      if (!next.file && (target.source === "/defs" || target.source.startsWith("/defs/"))) {
        checkDefinitions();
        // 引用定义中的一部分时，不再以另一种语法解读外层声明。
        if (syntax.string) used.add(target.source.split("/", 3).join("/"));
      }
      resolving.add(key);
      try {
        const part = read(target.value, next.file ? key : target.source, site, selection, depth + 1, next, resolving);
        if (syntax.references && next.file && next.file !== doc.file) {
          (part.via ??= []).push({ file: next.file, levels: 0 });
        }
        return part;
      } finally {
        resolving.delete(key);
      }
    }

    if (site !== undefined && syntax.string && typeof value === "string") {
      const item = syntax.string(value, site, doc.file);
      if (typeof item !== "string") return follow(item.ref);
      value = item;
    }
    if (site !== undefined && syntax.opaque?.(site)) site = undefined;
    const next = (key: string | number, fields?: Fields) => site === undefined ? undefined : syntax.descend(site, key, fields);
    if (Array.isArray(value)) {
      return { source, value: value.map((item, i) => read(item, child(source, i), next(i), undefined, depth + 1, doc, resolving)) };
    }
    if (!object(value)) {
      const deferred = typeof value === "string" && site !== undefined && syntax.deferMerge?.(site);
      return { source, value, deferred };
    }

    if (site !== undefined && ("$ref" in value || "$merge" in value)) {
      if (Object.keys(value).length !== 1) throw new Error(source + "：$ref、$merge 不允许同级字段");
      if ("$ref" in value) return follow(value.$ref);
      const items = value.$merge;
      if (!Array.isArray(items) || !items.length) throw new Error(source + "/$merge：必须是非空数组");
      const parts = items.map((item, i) => read(item, source + "/$merge/" + i, site, selection, depth + 1, doc, resolving));
      if (parts.some(part => part.deferred)) return pending(source, parts);
      return parts.reduce((left, right) => merge(left, right, checkDelayed));
    }

    const byName = selection !== undefined && "byName" in selection;
    const delayed = byName || (site !== undefined && syntax.needsSiblings?.(site));
    const selected = byName ? undefined : selection;
    // 取值时外层引用已返回，同一张表的入口共用其引用链快照。
    const parents = delayed && resolving.size ? new Set(resolving) : resolving;
    let keys: string[];
    if (selected) {
      keys = [];
      for (const key of selected.keys()) if (Object.hasOwn(value, key)) keys.push(key);
    } else keys = Object.keys(value);
    const atomic = site === undefined ? undefined : syntax.atomicChild?.(site, keys, source);
    const parts = new Map<string, Part>();
    for (const key of keys) {
      const path = child(source, key);
      const choice = byName ? selection.byName : selected?.get(key);
      if (delayed) {
        // 先保留键名；取值时才知道选中的入口或合并后的同级字段。引用仍相对原文。
        nameCharacters -= path.length;
        if (--names < 0 || nameCharacters < 0) throw new Error(source + "：" + syntax.label + "展开超限");
        const load: Read = fields => read(value[key], path, atomic ?? next(key, fields), choice, depth + 1, doc, parents);
        parts.set(key, { source: path, value: null, declarations: load });
      } else {
        parts.set(key, read(value[key], path, atomic ?? next(key), choice, depth + 1, doc, resolving));
      }
    }
    return { source, value: parts, byName, atomic: site === undefined || atomic !== undefined };
  }

  function collect(part: Part, sources?: Record<string, string>, at = ""): Json {
    characters -= at.length;
    if (characters < 0) throw new Error(part.source + "：" + syntax.label + "展开超限");
    if (sources) sources[at] = part.source;
    if (syntax.references && part.via) for (const { file, levels } of part.via) {
      let field = at;
      for (let i = 0; i < levels; i++) field = field.slice(0, field.lastIndexOf("/"));
      let files = syntax.references.get(field);
      if (!files) syntax.references.set(field, files = new Set());
      files.add(file);
    }
    const value = part.value;
    if (Array.isArray(value)) {
      const path = part.deferred ? at + "/$merge" : at;
      const items = value.map((item, i) => collect(item, sources, child(path, i)));
      return part.deferred ? { $merge: items } : items;
    }
    if (value instanceof Map) {
      if (!part.byName) {
        return Object.fromEntries(Array.from(value, ([key, item]) =>
          [key, collect(readField(item, value), sources, child(at, key))]));
      }
      const result: Record<string, Json> = {};
      for (const [key, item] of value) {
        Object.defineProperty(result, key, {
          enumerable: true, configurable: true,
          get() {
            const field = collect(readField(item, value), sources, child(at, key));
            Object.defineProperty(result, key, { value: field, enumerable: true, configurable: true, writable: true });
            return field;
          },
        });
      }
      return result;
    }
    return value;
  }

  // 点查只在引用到定义时检查表结构；完整检查还按指定语法展开未用定义。
  function checkDefinitions(site?: Site) {
    const { defs = {} } = root;
    if (!object(defs)) throw new Error("/defs：需要对象");
    if (site === undefined) return;
    for (const [name, value] of Object.entries(defs)) {
      if (!(syntax.string && typeof value === "string") && (value === null || typeof value !== "object")) continue;
      const source = child("/defs", name);
      if (used.has(source)) continue;
      const part = read(value, source, site);
      if (checkDelayed) checkDiscarded(part);
    }
  }
  return { read, collect, checkDefinitions };
}
