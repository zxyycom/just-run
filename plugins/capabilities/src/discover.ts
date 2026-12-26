import { dirname, resolve } from "node:path";
import { localFile, object, readInput, type Context, type Fields } from "./input.ts";

export type Value = string | number | boolean;
export type Rule = Value[] | { type: "integer" | "number" | "string"; min: number; max: number };
type Requirement = { key: string; value: Value; size?: number };

function scalar(value: unknown): value is Value {
  return typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value);
}

function keys(data: Fields, allowed: string[], at: string) {
  for (const key of Object.keys(data)) {
    if (!allowed.includes(key)) throw new Error(at + "：未知字段 " + key);
  }
}

function rule(raw: unknown, at: string): Rule {
  if (scalar(raw)) return [raw];
  if (Array.isArray(raw) && raw.length && raw.every(scalar)) return raw;
  if (!object(raw)) throw new Error(at + "：请写精确值、非空枚举或范围");
  keys(raw, ["type", "min", "max"], at);
  const { type = "integer", min, max } = raw;
  if (type !== "integer" && type !== "number" && type !== "string") {
    throw new Error(at + "：type 可选 integer、number、string");
  }
  const floor = raw.type === undefined ? 1 : type === "string" ? 0 : -Infinity;
  const valid = type === "number" ? Number.isFinite : Number.isSafeInteger;
  function bound(value: unknown, fallback: number) {
    if (value === undefined) return fallback;
    if (typeof value !== "number" || value < floor || !valid(value)) {
      throw new Error(at + "：默认范围为正整数；有符号整数用 integer，小数用 number，字符串长度用非负整数");
    }
    return value;
  }
  const low = bound(min, floor);
  const high = bound(max, Infinity);
  if (low > high) throw new Error(at + "：min 不能大于 max");
  return { type, min: low, max: high };
}

function groups(raw: unknown, name: string) {
  if (raw === undefined) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  if (!items.length) throw new Error(name + "：match 至少写一组条件");
  return items.map((item, i) => {
    const at = name + ".match[" + i + "]";
    if (!object(item) || !Object.keys(item).length) throw new Error(at + "：需要非空条件组");
    return new Map(Object.entries(item).map(([key, value]) => [key, rule(value, at + "." + key)]));
  });
}

function tagsOf(raw: unknown, at: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.every(tag => typeof tag === "string" && tag.trim())) {
    throw new Error(at + ".tags：请用非空字符串组成的列表");
  }
  return raw;
}

// 提供方未写 exports 时，JR 以 plugins 作为其公开入口。
function project(root: string, manifest: Fields, alias = "") {
  const own = object(manifest.exports) && object(manifest.exports.actions) ? manifest.exports.actions : {};
  const plugins = object(manifest.plugins) ? manifest.plugins : {};
  const actions = alias && manifest.exports === undefined ? plugins : own;
  return { root, alias, actions, plugins, defaultAction: manifest.defaultAction, capabilities: manifest.capabilities };
}

export type Project = ReturnType<typeof project>;

// 只读使用方明确挂载的本地项目，不遍历提供方的依赖，也不猜包或发行版的安装位置。
async function sources(ctx: Context) {
  const root = ctx.cli.projectDir ?? ctx.cli.cwd;
  const consumer = project(root, await localFile("jr.yaml", ctx));
  const projects = [consumer];
  for (const [alias, spec] of Object.entries(consumer.plugins)) {
    const ref = object(spec) ? spec.module : spec;
    if (typeof ref !== "string" || !/\.ya?ml$/i.test(ref) || /^[/$\\]|:/.test(ref)) continue;
    // 命令提供方不是候选来源，包管理器可以通过链接安装它。
    if (ctx.cli.commandDir && resolve(root, ref) === resolve(ctx.cli.commandDir, "jr.yaml")) continue;
    let base = root;
    let file = ref.replaceAll("\\", "/");
    while (file.startsWith("../")) {
      base = dirname(base);
      file = file.slice(3);
    }
    const provider = await localFile(file, ctx, base);
    projects.push(project(dirname(resolve(base, file)), provider, alias));
  }
  return projects;
}

function select({ alias, actions, capabilities }: Project, search: string | undefined, tags: string[]) {
  if (capabilities === undefined) return [];
  const prefix = alias ? alias + "." : "";
  if (!Array.isArray(capabilities)) throw new Error(prefix + "capabilities：请用列表声明");
  const entries = [];
  for (const [i, raw] of capabilities.entries()) {
    if (!object(raw) || typeof raw.name !== "string" || !raw.name.trim()) {
      throw new Error(prefix + "capabilities[" + i + "]：需要名称");
    }
    if (search && !raw.name.toLowerCase().includes(search)) continue;
    const labels = tagsOf(raw.tags, raw.name);
    if (!tags.every(tag => labels.includes(tag))) continue;
    keys(raw, ["name", "action", "tags", "match"], raw.name);
    if (typeof raw.action !== "string" || !/^\$[^\s$]+$/.test(raw.action)) {
      throw new Error(raw.name + "：action 请写 $动作名");
    }
    const key = raw.action.slice(1);
    const action = "$" + prefix + key;
    if (prefix && !Object.hasOwn(actions, key)) {
      throw new Error(raw.name + "：" + action + " 需要提供方直接公开的动作");
    }
    const summary = { name: raw.name, action, tags: labels, ...(raw.match !== undefined && { match: raw.match }) };
    entries.push({ summary, groups: groups(raw.match, raw.name) });
  }
  return entries;
}

export async function directory(ctx: Context, name?: string, tags: string[] = []) {
  const projects = await sources(ctx);
  const search = name?.toLowerCase();
  const entries = projects.flatMap(source => select(source, search, tags));
  return { entries, projects };
}

export async function list({ name, tag }: { name?: string; tag?: string }, ctx: Context) {
  const { entries } = await directory(ctx, name, tag === undefined ? [] : [tag]);
  return entries.map(entry => entry.summary);
}

function requirements(input: Fields) {
  keys(input, ["name", "tags", "match"], "需求");
  if (input.name !== undefined && typeof input.name !== "string") throw new Error("需求.name：需要名称片段");
  if (!object(input.match) || !Object.keys(input.match).length) throw new Error("需求.match：请提供要比较的字段");
  const fields = Object.entries(input.match).map(([key, value]) => {
    if (!scalar(value)) throw new Error("需求.match." + key + "：请写一个数值、字符串或布尔值");
    // 提示词可能很长，按 Unicode 码点只数一次，供所有候选共用。
    return { key, value, size: typeof value === "string" ? [...value].length : undefined };
  });
  return { name: input.name, tags: tagsOf(input.tags, "需求"), fields };
}

function accepts(rule: Rule, value: Value, size?: number) {
  if (Array.isArray(rule)) return rule.includes(value);
  const n = rule.type === "string" ? size : value;
  return typeof n === "number" && (rule.type !== "integer" || Number.isSafeInteger(n)) && n >= rule.min && n <= rule.max;
}

// 同组内冲突优先于未知；跨组则任一整组命中即可。每个失败组只取首个冲突。
function compare(groups: Map<string, Rule>[], fields: Requirement[]) {
  const conflicts: string[] = [];
  nextGroup: for (const group of groups) {
    let missing = false;
    for (const { key, value, size } of fields) {
      const rule = group.get(key);
      if (!rule) missing = true;
      else if (!accepts(rule, value, size)) {
        conflicts.push(key);
        continue nextGroup;
      }
    }
    if (!missing) return "matches";
  }
  return !groups.length || conflicts.length < groups.length ? "unknown" : conflicts;
}

export async function match({ file, details }: { file: string; details?: boolean }, ctx: Context) {
  const { name, tags, fields } = requirements(await readInput(file, ctx));
  const { entries } = await directory(ctx, name, tags);
  const matches = [];
  const unknown = [];
  const excluded = [];
  for (const { summary: { name, action }, groups } of entries) {
    const result = compare(groups, fields);
    if (result === "matches") matches.push({ name, action });
    else if (result === "unknown") unknown.push({ name, action });
    else if (details) excluded.push({ name, action, conflicts: result });
  }
  const excludedCount = entries.length - matches.length - unknown.length;
  return { matches, unknown, excludedCount, ...(details && { excluded }) };
}
