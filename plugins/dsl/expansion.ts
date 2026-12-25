import { child, object, pointerParts, type Json } from "../../packages/runtime/core/model.ts";

type Part = {
  source: string;
  value: null | boolean | number | string | Part[] | Map<string, Part>;
  atomic?: boolean;
  deferred?: boolean;
  via?: { file: string; levels: number }[];
};

// 依赖选版前保留命令表各部分及顺序。外层再合并分组时也不能吞掉挂载。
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
export function merge(left: Part, right: Part): Part {
  if (left.deferred && Array.isArray(left.value)) {
    left.value.push(right);
    return left;
  }
  if (left.deferred || right.deferred) return pending(left.source, [left, right]);
  if (left.atomic || right.atomic || !(left.value instanceof Map && right.value instanceof Map)) return right;
  if (left.via) distributeReferences(left);
  if (right.via) distributeReferences(right);
  for (const [key, part] of right.value) {
    const prior = left.value.get(key);
    left.value.set(key, prior ? merge(prior, part) : part);
  }
  return left;
}

export function jsonPointer(root: Json, ref: Json, at: string) {
  if (typeof ref !== "string" || !(ref === "#" || ref.startsWith("#/"))) {
    throw new Error(at + "：$ref 只接受文档内 # JSON Pointer");
  }
  let source: string;
  try {
    source = decodeURIComponent(ref.slice(1));
  } catch {
    throw new Error(at + "：$ref 百分号编码无效");
  }
  if (/~(?![01])/.test(source)) throw new Error(at + "：$ref 仅支持 ~0 和 ~1 转义");
  let value = root;
  for (const key of pointerParts(source)) {
    if (Array.isArray(value) && /^(0|[1-9]\d*)$/.test(key) && Object.hasOwn(value, key)) {
      value = value[Number(key)];
    } else if (object(value) && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      throw new Error(at + "：$ref 引用不存在，#" + source);
    }
  }
  return { value, source };
}

type Document = { root: Json; file: string };

type Syntax<Site> = {
  label: string;
  // 引用沿用使用处的语法。返回 undefined 表示整棵子树是原样数据，仍须计入预算。
  descend(site: Site, key: string | number): Site | undefined;
  string?(value: string, site: Site, from: string): string | { ref: string };
  load?(file: string, from: string): Document;
  references?: Map<string, Set<string>>;
  opaque?(site: Site): boolean;
  call?(site: Site, keys: string[], source: string): Site | undefined;
  deferMerge?(site: Site): boolean;
};

export function createExpansion<Site>(root: Record<string, Json>, syntax: Syntax<Site>) {
  const { defs = {} } = root;
  if (!object(defs)) throw new Error("/defs：需要对象");
  const first = { root, file: "" };
  // 只记已用的定义。片段查询不调用 checkUnused，无需逐次遍历整张定义表。
  const used = new Set<string>();

  // 每份文档共享预算，包括重复引用、被覆盖的分支和模板的每次实例化。
  let nodes = 100_000;
  let characters = 16 * 1024 * 1024;
  const resolving = new Set<string>();

  function read(value: Json, source: string, site: Site | undefined, depth = 0, doc: Document = first): Part {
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
      resolving.add(key);
      // 引用 defs 中的一部分时，不能再把其外层当作一份未使用的动作声明解读。
      if (syntax.string && !next.file && target.source.startsWith("/defs/")) {
        used.add(target.source.split("/", 3).join("/"));
      }
      const part = read(target.value, next.file ? key : target.source, site, depth + 1, next);
      if (syntax.references && next.file && next.file !== doc.file) {
        (part.via ??= []).push({ file: next.file, levels: 0 });
      }
      resolving.delete(key);
      return part;
    }

    if (site !== undefined && syntax.string && typeof value === "string") {
      const item = syntax.string(value, site, doc.file);
      if (typeof item !== "string") return follow(item.ref);
      value = item;
    }
    if (site !== undefined && syntax.opaque?.(site)) site = undefined;
    const next = (key: string | number) => site === undefined ? undefined : syntax.descend(site, key);
    if (Array.isArray(value)) {
      return { source, value: value.map((item, i) => read(item, child(source, i), next(i), depth + 1, doc)) };
    }
    if (!object(value)) {
      const deferred = typeof value === "string" && site !== undefined && syntax.deferMerge?.(site);
      return { source, value, deferred };
    }

    const keys = Object.keys(value);
    if (site !== undefined && ("$ref" in value || "$merge" in value)) {
      if (keys.length !== 1) throw new Error(source + "：$ref、$merge 不允许同级字段");
      if ("$ref" in value) return follow(value.$ref);
      const items = value.$merge;
      if (!Array.isArray(items) || !items.length) throw new Error(source + "/$merge：必须是非空数组");
      const parts = items.map((item, i) => read(item, source + "/$merge/" + i, site, depth + 1, doc));
      if (parts.some(part => part.deferred)) return pending(source, parts);
      return parts.reduce(merge);
    }

    const call = site === undefined ? undefined : syntax.call?.(site, keys, source);
    const parts = new Map<string, Part>();
    for (const key of keys) {
      parts.set(key, read(value[key], child(source, key), call ?? next(key), depth + 1, doc));
    }
    return { source, value: parts, atomic: site === undefined || call !== undefined };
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
      return Object.fromEntries(Array.from(value, ([key, item]) => [key, collect(item, sources, child(at, key))]));
    }
    return value;
  }

  const checkUnused = (site: Site) => {
    for (const [name, value] of Object.entries(defs)) {
      if (!(syntax.string && typeof value === "string") && (value === null || typeof value !== "object")) continue;
      const source = child("/defs", name);
      if (!used.has(source)) read(value, source, site);
    }
  };
  return { read, collect, checkUnused };
}
