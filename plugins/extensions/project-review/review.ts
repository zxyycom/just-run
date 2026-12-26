import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

type Invocation = string | { file: string; args: string[] };
type Phase = "runtime" | "build" | "dev";
type Reference = { field: string; path: string; kind: "manifest" | "module" | "resource" | "data" | "package"; phase: Phase };
type LegacyReference = Omit<Reference, "kind"> & { kind: "project" };
type Edge = { from: string; spec: string; to?: string };
type Analysis = { imports: Edge[]; unknown: { file: string; reason: string }[] };
type Context = {
  get(slot: unknown): Promise<Invocation>;
  call(target: unknown, input: { file: string }): Promise<(Reference | LegacyReference)[]>;
  call(target: unknown, input: { root: string; files: string[] }): Promise<Analysis>;
};

async function selection(invocation: Invocation, hasImports: boolean) {
  const manifest = typeof invocation === "string" ? invocation : invocation.file;
  if (!isAbsolute(manifest)) throw new Error("invocation 需要项目清单绝对路径");
  if (typeof invocation === "string") return { file: manifest, analyze: hasImports };
  const { values, positionals } = parseArgs({
    args: invocation.args, options: { imports: { type: "boolean" } }, allowPositionals: true,
  });
  const [target] = positionals;
  if (positionals.length > 1 || target === "") throw new Error("用法：boundaries [项目目录或清单] [--imports]");
  if (values.imports && !hasImports) throw new Error("--imports 需要绑定构建导入分析动作");
  let file = manifest;
  if (target) {
    file = resolve(target);
    if ((await stat(file)).isDirectory()) file = join(file, "jr.yaml");
  }
  return { file, analyze: values.imports === true };
}

function missing(error: unknown) {
  if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
  throw error;
}

function inside(root: string, path: string) {
  const local = relative(root, path);
  return local !== ".." && !local.startsWith(".." + sep) && !isAbsolute(local);
}

// 文件尚未生成时也要识别已存在的目录链接；不能把未解析的路径当成已证实的内部入口。
async function location(path: string) {
  for (let parent = path; ; parent = dirname(parent)) {
    const actual = await realpath(parent).catch(missing);
    if (actual) return { target: join(actual, relative(parent, path)), exists: parent === path };
    if (dirname(parent) === parent) return { target: path, exists: false };
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// 只接受普通路径段。条件、模式、URL 转义和路径归一化都不在精确比较的范围内。
function exactPath(path: string) {
  return path.startsWith("./") && path.slice(2).split("/").every(part =>
    /^[\w.~@+-]+$/.test(part) && part !== "." && part !== ".." && part.toLowerCase() !== "node_modules");
}

function exactExports(value: unknown) {
  const entries = typeof value === "string" ? { ".": value } : value;
  if (!record(entries)) return;
  const paths = new Map<string, string>();
  for (const [key, target] of Object.entries(entries)) {
    if (key !== "." && !exactPath(key)) return;
    if (typeof target !== "string" || !exactPath(target)) return;
    paths.set(key, target);
  }
  return paths;
}

async function readPackage(dir: string) {
  const file = join(dir, "package.json");
  const text = await readFile(file, "utf8").catch(missing);
  if (text === undefined) return;
  let manifest: unknown;
  try { manifest = JSON.parse(text); }
  catch { throw new Error(file + "：无法解析包清单 JSON"); }
  if (!record(manifest)) throw new Error(file + "：需要包清单对象");
  const paths = exactExports(manifest.exports);
  let files: Promise<Set<string>> | undefined;
  return {
    manifest, paths,
    publicFiles() {
      if (paths) return files ??= resolveTargets(dir, paths);
    },
  };
}

// 相对导入比较实际文件，避免把经目录链接公开的文件误判为内部实现。
async function resolveTargets(dir: string, paths: Map<string, string>) {
  const files = new Set<string>();
  for (const path of new Set(paths.values())) {
    const actual = await realpath(join(dir, path)).catch(missing);
    if (actual) files.add(actual);
  }
  return files;
}

// 同一轮审阅复用清单和缺失结果。外部清单不可用时不能越过它借用上级包的导出。
function packageReader(root: string) {
  const cache = new Map<string, ReturnType<typeof readPackage>>();
  function read(dir: string) {
    let result = cache.get(dir);
    if (!result) {
      result = readPackage(dir);
      cache.set(dir, result);
    }
    return result;
  }
  async function externalFiles(target: string) {
    for (let dir = dirname(target); !inside(dir, root); dir = dirname(dir)) {
      const pkg = await read(dir);
      if (pkg) return pkg.publicFiles();
      if (dirname(dir) === dir) break;
    }
  }
  return { read, externalFiles };
}

// 只核对本项目的包声明，不借用上级工作区的安装结果。
async function packageScope(root: string, packages: ReturnType<typeof packageReader>) {
  const own = await packages.read(root);
  if (!own) return;
  const { manifest } = own;
  const file = join(root, "package.json");
  const runtime = new Set<string>();
  const dev = new Set<string>();
  for (const key of ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"]) {
    const group = manifest[key];
    if (group === undefined) continue;
    if (!record(group)) throw new Error(file + "：" + key + " 需要对象");
    for (const name of Object.keys(group)) (key === "devDependencies" ? dev : runtime).add(name);
  }
  const self = "exports" in manifest ? manifest.name : undefined;
  return {
    declares: (name: string, phase: Phase) => self === name || runtime.has(name) || (phase !== "runtime" && dev.has(name)),
    async exportsFor(name: string) {
      if (name === self) return own.paths;
      const dep = await packages.read(join(root, "node_modules", name)).catch(() => undefined);
      return dep?.paths;
    },
  };
}

async function exportFile(path: string) {
  try {
    const target = await realpath(path);
    if ((await stat(target)).isFile()) return target;
  } catch (error) {
    if (!(error instanceof Error && "code" in error
      && (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "ELOOP"))) throw error;
  }
}

export async function review(input: { invocation?: unknown; project?: unknown; references: unknown; imports?: unknown }, ctx: Context) {
  const legacy = Object.hasOwn(input, "project");
  if (legacy && Object.hasOwn(input, "invocation")) throw new Error("invocation 与 project 不能同时指定");
  const invocation = await ctx.get(legacy ? input.project : input.invocation);
  const { file, analyze } = await selection(invocation, input.imports !== undefined);
  const root = await realpath(dirname(file));
  const references = await ctx.call(input.references, { file: join(root, basename(file)) });
  const outside: { from: string; target: string; phase: Phase }[] = [];
  const undeclared: { from: string; package: string; phase: Phase }[] = [];
  const unknown: Analysis["unknown"] = [];
  const internal: { from: string; target: string; phase: Phase }[] = [];
  const unexported: { from: string; spec: string; phase: Phase }[] = [];
  const entries = new Set<string>();
  const byPhase = { runtime: new Set<string>(), build: new Set<string>(), dev: new Set<string>() };
  const packages = packageReader(root);
  const unverified = new Set<string>();
  function unverifiedImport(file: string, reason: string) {
    const key = JSON.stringify([file, reason]);
    if (unverified.has(key)) return;
    unverified.add(key);
    unknown.push({ file, reason });
  }

  const scopes = new Map<string, ReturnType<typeof packageScope>>();
  function scopeAt(dir: string) {
    let scope = scopes.get(dir);
    if (!scope) {
      scope = packageScope(dir, packages);
      scopes.set(dir, scope);
    }
    return scope;
  }
  async function importScope(from: string) {
    for (let dir = dirname(from); inside(root, dir); dir = dirname(dir)) {
      const scope = await scopeAt(dir);
      if (scope) return scope;
      if (dir === root) break;
    }
  }
  async function checkPackage(source: Reference | Edge, phase: Phase) {
    const manifest = "field" in source;
    const from = manifest ? source.field : source.from;
    const spec = manifest ? source.path : source.spec;
    // 未解析到文件不等于 npm 包。别名、URL 和其他协议没有可靠的包名。
    const name = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*(?=\/|$)/.exec(spec)?.[0];
    if (!name) return unverifiedImport(from, "无法从导入说明符确定包名");
    const packageScope = manifest ? await scopeAt(root) : await importScope(from);
    if (!packageScope) return unverifiedImport(from, "项目缺少 package.json，无法核对：" + name);
    if (!packageScope.declares(name, phase)) {
      undeclared.push({ from, package: name, phase });
      return;
    }
    if (manifest) return;
    const key = "." + spec.slice(name.length);
    const paths = key === "." || exactPath(key) ? await packageScope.exportsFor(name) : undefined;
    // 普通包的根入口也可以由 main 或默认文件提供。只有明确的导出表才限制它。
    if (key === "." && !paths) return;
    if (!paths) unverifiedImport(from, "无法核对包导出：" + spec);
    else if (!paths.has(key)) unexported.push({ from, spec, phase });
  }

  for (const item of references) {
    const reference: Reference = item.kind === "project" ? { ...item, kind: "manifest" } : item;
    const { field, path, kind, phase } = reference;
    if (kind === "package") {
      await checkPackage(reference, phase);
      continue;
    }
    if (!isAbsolute(path)) throw new Error(field + "：引用需要绝对路径");
    const { target, exists } = await location(path);
    const external = !inside(root, target);
    if (external || !inside(root, path)) {
      outside.push({ from: field, target: external ? target : path, phase });
    } else if (!exists) {
      unknown.push({ file: path, reason: field + "：引用不存在或链接已失效" });
    } else if (analyze && kind === "module" && /\.[cm]?[jt]sx?$/i.test(target)) {
      entries.add(target);
      byPhase[phase].add(target);
    }
  }
  if (analyze) {
    const own = await packages.read(root);
    if (own && "exports" in own.manifest) {
      const manifest = join(root, "package.json");
      if (!own.paths) unverifiedImport(manifest, "无法确定项目包导出入口");
      else for (const path of new Set(own.paths.values())) {
        if (!/\.[cm]?[jt]sx?$/i.test(path) || /\.d\.[cm]?ts$/i.test(path)) continue;
        const target = await exportFile(join(root, path));
        if (!target) {
          unverifiedImport(manifest, "包导出入口不存在或不是文件：" + path);
        } else if (!inside(root, target)) {
          unverifiedImport(manifest, "包导出入口指向项目外：" + path);
        } else {
          entries.add(target);
          byPhase.runtime.add(target);
        }
      }
    }
  }
  if (entries.size) {
    const report = await ctx.call(input.imports, { root, files: [...entries] });
    unknown.push(...report.unknown);
    // 从各用途的入口沿已解析的导入边传播。相同模块的循环和共享子图按用途只访问一次。
    const graph = Map.groupBy(report.imports, edge => edge.from);
    for (const phase of ["runtime", "build", "dev"] as const) {
      const queue = byPhase[phase];
      for (const from of queue) {
        for (const edge of graph.get(from) ?? []) {
          if (edge.to === undefined) await checkPackage(edge, phase);
          else if (!isAbsolute(edge.to)) throw new Error(from + "：导入目标需要绝对路径");
          else if (inside(root, edge.to)) queue.add(edge.to);
          else {
            outside.push({ from, target: edge.to, phase });
            if (/^\.{1,2}[/\\]/.test(edge.spec)) {
              const files = await packages.externalFiles(edge.to).catch(() => undefined);
              if (!files) unverifiedImport(from, "无法核对目标包导出：" + edge.to);
              else if (!files.has(edge.to)) internal.push({ from, target: edge.to, phase });
            }
          }
        }
      }
    }
  }
  return { file, analyzed: analyze, outside, undeclared, internal, unexported, unknown };
}
