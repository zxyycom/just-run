import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { checkName, object, text, type MissingOptionalPackage } from "@just-run/contracts";
import { OptionalPackageMissing } from "@just-run/contracts/bindings";
import { bindingOptions, entryInfo } from "./config.ts";
import { readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { isPackageRef, type ProjectRef } from "./references.ts";
import { checkRuntime } from "./release.ts";
import { findProjectSource } from "./source.ts";

export type Options = { version?: string; target?: string };
export type ProjectSource = string | ProjectDefinition;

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

async function readDependency(file: string, name: string, ref: ProjectRef, version?: string) {
  const source = await findProjectSource(file, name, ref, version);
  if (!source) return undefined;
  return { source, definition: await readProjectDefinition(source.file, source.doc) };
}

export type Scope = { dependencies: Map<string, ReturnType<typeof readDependency>> };

export function scopedDependency(scope: Scope, file: string, alias: string, ref: ProjectRef, version?: string) {
  return once(scope.dependencies, JSON.stringify([file, alias, version]), () => readDependency(file, alias, ref, version));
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
export async function openProject(
  source: ProjectSource, parents: string[], walk: Traversal, scope: Scope, version?: string,
) {
  const file = typeof source === "string" ? resolve(source) : source.file;
  const identity = await realpath(file);
  walk.files?.add(identity);
  const chain = [...parents, identity];
  if (parents.includes(identity)) throw new Error("项目循环依赖：" + chain.join(" -> "));
  const definition = typeof source === "string" ? await readProjectDefinition(file) : source;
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

export type Project = Awaited<ReturnType<typeof openProject>>;

// 名字本身也可以含点。检查每个实际声明的候选，不能只取最长前缀。
export function* candidates(table: object, name: string) {
  for (let i = name.indexOf("."); i !== -1; i = name.indexOf(".", i + 1)) {
    const prefix = name.slice(0, i);
    if (Object.hasOwn(table, prefix)) yield prefix;
  }
  if (Object.hasOwn(table, name)) yield name;
}

export async function actionDeclaration(project: Project, name: string, group: "plugins" | "exports.actions") {
  const { definition: owner } = project;
  const { file, doc, limits, version } = owner;
  const at = file + " " + group + "." + name;
  if (group !== "plugins") checkName(name, at);
  const value = (group === "plugins" ? owner.plugins : owner.actions)[name];
  const spec = typeof value === "string" ? { module: value } : value;
  if (!object(spec)) throw new Error(at + "：需要模块或入口声明");
  const info = entryInfo(spec, doc, at);
  if (spec.hosted !== undefined && typeof spec.hosted !== "boolean") throw new Error(at + ".hosted：需要布尔值");
  if ("native" in spec && "module" in spec) throw new Error(at + "：native 与 module 不能并用");
  const module = "native" in spec ? undefined : text(spec.module, at + ".module");
  const settings = await bindingOptions(spec, dirname(file), at, limits, version);
  return { project, name, at, group, spec, module, settings, info };
}

// 按直接依赖别名可以用提供方的默认动作或公开动作。余下的名字是完整导出名，
// 不是从提供方继续查找私有绑定的路径。先判重，再读取所选契约，最后才可能导入实现。
type Candidate =
  | { local: true }
  | { provider: ProjectDefinition; name: string; asDefault: boolean }
  | { unavailable: MissingOptionalPackage; error: OptionalPackageMissing };

async function privateAction(project: Project, target: string) {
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

export async function publicAction(project: Project, name: string) {
  if (await privateAction(project, name)) throw new Error(project.definition.file + "：最终名称冲突 " + name);
  return actionDeclaration(project, name, "exports.actions");
}

export type Action = Awaited<ReturnType<typeof actionDeclaration>>;
export type Match = (Action & { asDefault?: boolean }) | ReturnType<Project["missing"]>;

export async function findAction(project: Project, name: string, publicOnly = false): Promise<Match | undefined> {
  if (Object.hasOwn(project.definition.actions, name)) return publicAction(project, name);
  if (publicOnly) return;
  const match = await privateAction(project, name);
  if (!match || "unavailable" in match) return match;
  if ("local" in match) return actionDeclaration(project, name, "plugins");
  const child = await openProject(match.provider, project.chain, project.walk, project.scope);
  return { ...await publicAction(child, match.name), asDefault: match.asDefault };
}
