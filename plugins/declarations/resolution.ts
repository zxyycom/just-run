import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { type MissingOptionalPackage, type Json } from "@just-run/contracts";
import { OptionalPackageMissing } from "@just-run/contracts/bindings";
import { parseAction } from "@just-run/actions/read";
import { entryInfo } from "@just-run/sources/metadata";
import { readActions, type ActionSource, type CommandSource } from "./manifest.ts";
import { isPackageRef, type ProjectRef } from "@just-run/sources/references";
import { checkRuntime } from "@just-run/sources/release";
import { findProjectSource } from "@just-run/sources/resolve";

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

type Selections = Map<string, ReturnType<typeof findProjectSource>>;

async function readDependency<T extends Source>(read: Reader<T>, selected: ReturnType<typeof findProjectSource>) {
  const source = await selected;
  if (source) return { source, definition: await read(source.file, source.doc) };
}

// 每轮查询由调用方选择读取范围，递归时沿用同一读取器；只在本轮合并选源。
export type Scope<T extends Source = ActionSource> = {
  read: Reader<T>; selections?: Selections; dependencies: Map<string, ReturnType<typeof readDependency<T>>>;
};

export function scopedDependency<T extends Source>(scope: Scope<T>, file: string, alias: string, ref: ProjectRef, version?: string) {
  const key = JSON.stringify([file, alias, version]);
  return once(scope.dependencies, key, () => {
    const select = () => findProjectSource(file, alias, ref, version);
    return readDependency(scope.read, scope.selections ? once(scope.selections, key, select) : select());
  });
}

function selectVersion(projects: string[], file: string, selection: string) {
  const split = selection.lastIndexOf("@");
  const alias = split < 0 ? (projects.length === 1 ? projects[0] : undefined) : selection.slice(0, split);
  const version = selection.slice(split + 1);
  if (!alias || !projects.includes(alias) || !version) {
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
  checkRuntime(definition.doc.runtime, file);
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

export async function actionDeclaration(project: Opened, name: string, group: "plugins" | "exports.actions") {
  const { definition: owner } = project;
  const { spec, module, options: settings, at } = parseAction(owner, name, group);
  const info = entryInfo(spec, owner.doc, at);
  return { project, name, at, group, spec, module, settings, info };
}

// 按直接依赖别名可以用提供方的默认动作或公开动作。余下的名字是完整导出名，
// 不是从提供方继续查找私有绑定的路径。先判重，再读取所选契约，最后才可能导入实现。
type Candidate =
  | { local: true }
  | { provider: ActionSource; name: string; asDefault: boolean }
  | { unavailable: MissingOptionalPackage; error: OptionalPackageMissing };

async function privateAction(project: Opened, target: string) {
  const { definition: owner } = project;
  let match: Candidate | undefined;
  for (const alias of candidates(owner.plugins, target)) {
    let item: Candidate;
    if (!owner.refs[alias]) {
      if (alias !== target) continue;
      item = { local: true };
    } else {
      const found = await project.dependency(alias);
      if (!found) {
        item = project.missing(alias);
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

export async function publicAction(project: Opened, name: string) {
  if (await privateAction(project, name)) throw new Error(project.definition.file + "：最终名称冲突 " + name);
  return actionDeclaration(project, name, "exports.actions");
}

export type Action = Awaited<ReturnType<typeof actionDeclaration>>;
export type Match = (Action & { asDefault?: boolean }) | ReturnType<Opened["missing"]>;

export async function findAction(project: Opened, name: string, publicOnly = false): Promise<Match | undefined> {
  if (Object.hasOwn(project.definition.actions, name)) return publicAction(project, name);
  if (publicOnly) return;
  const match = await privateAction(project, name);
  if (!match || "unavailable" in match) return match;
  if ("local" in match) return actionDeclaration(project, name, "plugins");
  const child = await openScope(match.provider, project.chain, project.walk, project.scope);
  return { ...await publicAction(child, match.name), asDefault: match.asDefault };
}

export async function selectAction(
  owner: ActionSource, target: string,
  { consumer, version, read = readActions }: { consumer?: string; version?: string; read?: Reader<ActionSource> } = {},
) {
  const parents = consumer ? [await realpath(consumer)] : [];
  const project = await openScope(owner, parents, {}, { read, dependencies: new Map() }, version);
  const selected = await findAction(project, target, !!consumer);
  if (!selected) throw new Error(owner.file + "：未找到" + (consumer ? "公开" : "") + "动作 " + target);
  if ("unavailable" in selected) throw selected.error;
  const { name, at, module, settings } = selected;
  return { owner: selected.project.definition, name, at, module, settings };
}

// 公开动作保留作用域和冲突检查；不读取命令树或导入实现。
export async function actionEntries(source: ActionInput, version?: string, target?: string, selections?: Selections) {
  const scope: Scope = { read: readActions, selections, dependencies: new Map() };
  const opened = await openScope(source, [], {}, scope, version);
  if (target === undefined && opened.versionAlias) await opened.dependency(opened.versionAlias);
  const { actions, name: provider, defaultAction } = opened.definition;
  const entries = [];
  const names = target === undefined ? Object.keys(actions) : Object.hasOwn(actions, target) ? [target] : [];
  for (const name of names) {
    const { info, settings } = await publicAction(opened, name);
    entries.push({ name, declaredName: name, provider, defaultAction, ...info, ...settings, kind: "action" as const });
  }
  return entries;
}
