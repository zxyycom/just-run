import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

type Project = string | { file: string; args: string[] };
type Phase = "runtime" | "build" | "dev";
type Reference = { field: string; path: string; kind: "project" | "module" | "resource" | "data" | "package"; phase: Phase };
type Edge = { from: string; spec: string; to?: string };
type Analysis = { imports: Edge[]; unknown: { file: string; reason: string }[] };
type Context = {
  get(slot: unknown): Promise<Project>;
  call(target: unknown, input: { file: string }): Promise<Reference[]>;
  call(target: unknown, input: { root: string; files: string[] }): Promise<Analysis>;
};

async function selection(project: Project, hasImports: boolean) {
  const manifest = typeof project === "string" ? project : project.file;
  if (!isAbsolute(manifest)) throw new Error("project 需要项目清单绝对路径");
  if (typeof project === "string") return { file: manifest, analyze: hasImports };
  const { values, positionals } = parseArgs({
    args: project.args, options: { imports: { type: "boolean" } }, allowPositionals: true,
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

// 只核对本项目的包声明，不借用上级工作区的安装结果。
async function packageScope(root: string) {
  const file = join(root, "package.json");
  const text = await readFile(file, "utf8").catch(missing);
  if (text === undefined) return;
  let manifest: unknown;
  try { manifest = JSON.parse(text); }
  catch { throw new Error(file + "：无法解析包清单 JSON"); }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error(file + "：需要包清单对象");
  const runtime = new Set<string>();
  const dev = new Set<string>();
  for (const key of ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"]) {
    const group: unknown = Reflect.get(manifest, key);
    if (group === undefined) continue;
    if (!group || typeof group !== "object" || Array.isArray(group)) throw new Error(file + "：" + key + " 需要对象");
    for (const name of Object.keys(group)) (key === "devDependencies" ? dev : runtime).add(name);
  }
  return (name: string, phase: Phase) => ("name" in manifest && manifest.name === name && "exports" in manifest)
    || runtime.has(name) || (phase !== "runtime" && dev.has(name));
}

export async function review(input: { project: unknown; references: unknown; imports?: unknown }, ctx: Context) {
  const { file, analyze } = await selection(await ctx.get(input.project), input.imports !== undefined);
  const root = await realpath(dirname(file));
  const references = await ctx.call(input.references, { file: join(root, basename(file)) });
  const outside: { from: string; target: string; phase: Phase }[] = [];
  const undeclared: { from: string; package: string; phase: Phase }[] = [];
  const unknown: Analysis["unknown"] = [];
  const entries = new Set<string>();
  const byPhase = { runtime: new Set<string>(), build: new Set<string>(), dev: new Set<string>() };
  const unverified = new Set<string>();
  let scope: ReturnType<typeof packageScope> | undefined;
  async function checkPackage(from: string, spec: string, phase: Phase) {
    // 未解析到文件不等于 npm 包。别名、URL 和其他协议没有可靠的包名。
    const name = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*(?=\/|$)/.exec(spec)?.[0];
    const declares = name && await (scope ??= packageScope(root));
    if (declares) {
      if (!declares(name, phase)) undeclared.push({ from, package: name, phase });
      return;
    }
    // 不确定项没有阶段，共享模块不应按到达它的阶段重复提示。
    const key = JSON.stringify([from, name]);
    if (unverified.has(key)) return;
    unverified.add(key);
    const reason = name ? "项目缺少 package.json，无法核对：" + name : "无法从导入说明符确定包名";
    unknown.push({ file: from, reason });
  }
  for (const { field, path, kind, phase } of references) {
    if (kind === "package") {
      await checkPackage(field, path, phase);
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
  if (entries.size) {
    const report = await ctx.call(input.imports, { root, files: [...entries] });
    unknown.push(...report.unknown);
    // 从各用途的入口沿已解析的导入边传播。相同模块的循环和共享子图按用途只访问一次。
    const graph = Map.groupBy(report.imports, edge => edge.from);
    for (const phase of ["runtime", "build", "dev"] as const) {
      const queue = byPhase[phase];
      for (const from of queue) {
        for (const edge of graph.get(from) ?? []) {
          if (edge.to === undefined) await checkPackage(from, edge.spec, phase);
          else if (!isAbsolute(edge.to)) throw new Error(from + "：导入目标需要绝对路径");
          else if (inside(root, edge.to)) queue.add(edge.to);
          else outside.push({ from, target: edge.to, phase });
        }
      }
    }
  }
  return { file, analyzed: analyze, outside, undeclared, unknown };
}
