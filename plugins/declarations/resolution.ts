import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { checkName, object, text, type MissingOptionalPackage, type Json } from "@just-run/contracts";
import { OptionalPackageMissing } from "@just-run/contracts/plugin";
import { parseAction } from "@just-run/actions/read";
import { entryInfo } from "@just-run/sources/metadata";
import type { Entry } from "./discovery.ts";
import { readActionNames, readActions, readActionSummaries, type ActionSource, type CommandSource } from "./manifest.ts";
import { isPackageRef, type DependencyRef } from "@just-run/sources/references";
import { checkRuntime } from "@just-run/sources/release";
import { type browseSource, findDependencySource } from "@just-run/sources/resolve";

export type Options = { version?: string; target?: string };
export type ActionInput = string | ActionSource;

// 一轮查找只共享已完成的子图。另一条路径的祖先可能藏在子图内部，
// 命中时先排除这种交集；有交集则沿原路径重走，保留实际判环位置和诊断。
export type Completed<T> = { value: T; files: Set<string> };
export type Traversal = { files?: Set<string> };

export async function reuse<T, W extends Traversal>(
  walk: W, cache: Map<string, Completed<T>>, key: string, ancestors: string[],
  prepare: (next: W) => Promise<T>,
): Promise<T> {
  const cached = cache.get(key);
  let result: Completed<T>;
  if (cached && !ancestors.some(file => cached.files.has(file))) {
    result = cached;
  } else {
    const files = new Set<string>();
    const value = await prepare({ ...walk, files });
    result = { value, files };
    cache.set(key, result);
  }
  if (walk.files) for (const file of result.files) walk.files.add(file);
  return result.value;
}

// 在开始异步工作时占位。保留成功的结果，不让暂时失败或任意未命中名称占用缓存。
export function once<T>(cache: Map<string, Promise<T>>, name: string, load: () => Promise<T>): Promise<T> {
  const prior = cache.get(name);
  if (prior) return prior;
  const pending = load();
  cache.set(name, pending);
  pending.then(value => {
    if (value === undefined) cache.delete(name);
  }, () => cache.delete(name));
  return pending;
}

type Source = ActionSource | CommandSource;
type Reader<T extends Source> = (file: string, raw?: Json) => Promise<T>;

type Selections = Map<string, ReturnType<typeof findDependencySource>>;
type Browse = { file: string; find: ReturnType<typeof browseSource> };

async function readDependency<T extends Source>(read: Reader<T>, selected: ReturnType<typeof findDependencySource>) {
  const source = await selected;
  if (source) return { source, definition: await read(source.file, source.doc) };
}

// 每轮查询由调用方选择读取范围，递归时沿用同一读取器；只在本轮合并选源。
export type Scope<T extends Source = ActionSource> = {
  read: Reader<T>; mode?: "browse" | Browse; selections?: Selections; dependencies: Map<string, ReturnType<typeof readDependency<T>>>;
};

export function scopedDependency<T extends Source>(scope: Scope<T>, file: string, alias: string, ref: DependencyRef, version?: string) {
  const key = JSON.stringify([file, alias, version]);
  return once(scope.dependencies, key, () => {
    const { mode } = scope;
    const select = () => typeof mode === "object" && file === mode.file
      ? mode.find(alias, ref, version)
      : findDependencySource(file, alias, ref, version, mode && "browse");
    return readDependency(scope.read, scope.selections ? once(scope.selections, key, select) : select());
  });
}

function selectVersion(aliases: string[], file: string, selection: string) {
  const split = selection.lastIndexOf("@");
  const alias = split < 0 ? (aliases.length === 1 ? aliases[0] : undefined) : selection.slice(0, split);
  const version = selection.slice(split + 1);
  if (!alias || !aliases.includes(alias) || !version) {
    throw new Error(file + "：请用 --version 别名@版本 指定一个项目依赖");
  }
  return { alias, version };
}

// 每次跨项目都要按来路判环，显式选版则只作用于当前层。
export async function openScope<T extends Source>(
  source: string | T, parents: string[], walk: Traversal, scope: Scope<T>, version?: string,
) {
  const file = typeof source === "string" ? resolve(source) : source.file;
  const identity = await realpath(file);
  walk.files?.add(identity);
  const chain = [...parents, identity];
  if (parents.includes(identity)) throw new Error("项目循环依赖：" + chain.join(" -> "));
  const definition = typeof source === "string" ? await scope.read(file) : source;
  const { refs } = definition;
  const selection = version === undefined ? undefined : selectVersion(Object.keys(refs), file, version);

  function dependency(alias: string) {
    const requested = selection?.alias === alias ? selection.version : undefined;
    return scopedDependency(scope, file, alias, refs[alias], requested);
  }

  function missing(alias: string) {
    const ref = refs[alias];
    const at = file + " plugins." + alias;
    if (!isPackageRef(ref) || !ref.optional) throw new Error(at + "：无法定位必需依赖 " + alias);
    const unavailable = { alias, package: ref.package };
    return { unavailable, error: new OptionalPackageMissing(at, unavailable) };
  }

  return { definition, identity, parents, chain, version, versionAlias: selection?.alias, dependency, missing, walk, scope };
}

export type Opened<T extends Source = ActionSource> = Awaited<ReturnType<typeof openScope<T>>>;

// 名字本身也可以含点。检查每个实际声明的候选，不能只取最长前缀。
export function* candidates(table: object, name: string) {
  for (let i = name.indexOf("."); i !== -1; i = name.indexOf(".", i + 1)) {
    const prefix = name.slice(0, i);
    if (Object.hasOwn(table, prefix)) yield prefix;
  }
  if (Object.hasOwn(table, name)) yield name;
}

export async function actionDeclaration(opened: Opened, name: string, group: "plugins" | "exports.actions") {
  const { definition: owner } = opened;
  const { spec, module, options: settings, at } = parseAction(owner, name, group);
  const info = entryInfo(spec, at);
  return { opened, name, at, group, spec, module, settings, info };
}

// 按直接依赖别名可以用提供方的默认动作或公开动作。余下的名字是完整导出名，
// 不是从提供方继续查找私有绑定的路径。先判重，再读取所选契约，最后才可能导入实现。
type Candidate =
  | { local: true }
  | { provider: ActionSource; name: string; asDefault: boolean }
  | { unavailable: MissingOptionalPackage; error: OptionalPackageMissing };

async function privateAction(opened: Opened, target: string) {
  const { definition: owner } = opened;
  let match: Candidate | undefined;
  for (const alias of candidates(owner.plugins, target)) {
    let item: Candidate;
    if (!owner.refs[alias]) {
      if (alias !== target) continue;
      item = { local: true };
    } else {
      const found = await opened.dependency(alias);
      if (!found) {
        item = opened.missing(alias);
      } else {
        const provider = found.definition;
        const asDefault = alias === target;
        const name = asDefault ? provider.defaultAction : target.slice(alias.length + 1);
        if (!name || !Object.hasOwn(provider.actions, name)) continue;
        item = { provider, name, asDefault };
      }
    }
    if (match) throw new Error(owner.file + "：最终名称冲突 " + target);
    match = item;
  }
  return match;
}

async function publicLocation(opened: Opened, name: string) {
  if (await privateAction(opened, name)) throw new Error(opened.definition.file + "：最终名称冲突 " + name);
  return { opened, name, group: "exports.actions" as const };
}

export async function publicAction(opened: Opened, name: string) {
  await publicLocation(opened, name);
  return actionDeclaration(opened, name, "exports.actions");
}

export type Action = Awaited<ReturnType<typeof actionDeclaration>>;
export type Match = (Action & { asDefault?: boolean }) | ReturnType<Opened["missing"]>;

async function locate(opened: Opened, name: string, publicOnly: boolean) {
  if (Object.hasOwn(opened.definition.actions, name)) return publicLocation(opened, name);
  if (publicOnly) return;
  const match = await privateAction(opened, name);
  if (!match || "unavailable" in match) return match;
  if ("local" in match) return { opened, name, group: "plugins" as const };
  const child = await openScope(match.provider, opened.chain, opened.walk, opened.scope);
  return { ...await publicLocation(child, match.name), asDefault: match.asDefault };
}

// 调用方打开执行环境时已核对使用方。判重或查询只定位声明，绑定时才核对命中的提供方。
function selectedDeclaration(owner: ActionSource, { opened, name, group }: Pick<Action, "opened" | "name" | "group">) {
  const provider = opened.definition;
  if (provider !== owner) checkRuntime(provider.runtime, provider.file);
  return actionDeclaration(opened, name, group);
}

export async function findAction(opened: Opened, name: string, publicOnly = false): Promise<Match | undefined> {
  const match = await locate(opened, name, publicOnly);
  if (!match || "unavailable" in match) return match;
  const action = await selectedDeclaration(opened.definition, match);
  return "asDefault" in match ? { ...action, asDefault: match.asDefault } : action;
}

type Selection = { consumer?: string; version?: string; read?: Reader<ActionSource> };

async function selectedLocation(owner: ActionSource, target: string, { consumer, version, read = readActions }: Selection, mode?: "browse") {
  const parents = consumer ? [await realpath(consumer)] : [];
  const opened = await openScope(owner, parents, {}, { read, mode, dependencies: new Map() }, version);
  const selected = await locate(opened, target, !!consumer);
  if (!selected) throw new Error(owner.file + "：未找到" + (consumer ? "公开" : "") + "动作 " + target);
  if ("unavailable" in selected) throw selected.error;
  return selected;
}

export async function locateAction(owner: ActionSource, target: string, version?: string) {
  const { opened, name } = await selectedLocation(owner, target, { version, read: readActionNames }, "browse");
  return { owner: opened.definition, name };
}

export async function selectAction(owner: ActionSource, target: string, options: Selection = {}) {
  checkRuntime(owner.runtime, owner.file);
  const selected = await selectedLocation(owner, target, options);
  const { opened, name, at, module, settings } = await selectedDeclaration(owner, selected);
  return { owner: opened.definition, name, at, module, settings };
}

async function actionSummary(opened: Opened, name: string) {
  await publicLocation(opened, name);
  const { file, actions, version } = opened.definition;
  const at = file + " exports.actions." + name;
  checkName(name, at);
  const value = actions[name];
  const spec = typeof value === "string" ? {} : value;
  if (!object(spec)) throw new Error(at + "：需要模块或入口声明");
  return {
    info: entryInfo(spec, at),
    settings: { version: spec.version === undefined ? version : text(spec.version, at + ".version") },
  };
}

// 公开动作保留作用域和冲突检查；不读取命令树或导入实现。
export async function actionEntries(source: ActionInput, version?: string, target?: string, selections?: Selections, mode?: Scope["mode"]) {
  const scope: Scope = { read: mode ? readActionNames : readActions, mode, selections, dependencies: new Map() };
  const listing = mode && target === undefined;
  if (mode && typeof source === "string") source = await (listing ? readActionSummaries : readActions)(source);
  const opened = await openScope(source, [], {}, scope, version);
  if (target === undefined && opened.versionAlias) await opened.dependency(opened.versionAlias);
  const { actions, name: provider, defaultAction, runtime } = opened.definition;
  const entries: Extract<Entry, { kind: "action" }>[] = [];
  const names = target === undefined ? Object.keys(actions) : Object.hasOwn(actions, target) ? [target] : [];
  for (const name of names) {
    const entry = listing ? await actionSummary(opened, name) : await publicAction(opened, name);
    const reading = "spec" in entry && object(entry.spec)
      ? { manifest: opened.definition.file, docs: entry.spec.docs, documentation: entry.spec.documentation } : undefined;
    entries.push({ name, declaredName: name, provider, defaultAction, ...(runtime && { requiredRuntime: runtime }),
      ...entry.info, ...entry.settings, ...reading, kind: "action" });
  }
  return entries;
}
