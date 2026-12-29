import { execFile } from "node:child_process";
import { cp, mkdir, mkdtempDisposable, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { isStringArray, object, type Json } from "@just-run/contracts/values";
import { checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { readJson } from "@just-run/dsl/document";
import { packageName } from "@just-run/sources/package-name";
import { exactVersion } from "@just-run/sources/release";
import { checkLoads, compile } from "./compile.ts";
import { requireDirectory } from "./inputs.ts";
import { removeInlinedDependencies, selectModules } from "./module-entries.ts";

export interface LibraryOptions {
  directory: string;
  out: string;
  entries?: string[];
  version?: string;
  packages?: Record<string, "inline" | "external">;
  tsconfig?: string;
}

async function libraryFile(sourceDir: string, path: string, at: string) {
  const file = resolve(sourceDir, path);
  const local = relativeWithin(sourceDir, file);
  if (isAbsolute(path) || !local || local.split(sep).includes("node_modules")) throw new Error(at + "：需要项目内相对路径");
  await checkDirectory(dirname(file), sourceDir);
  if (!await regularFile(file)) throw new Error(at + "：缺少文件 " + path);
  return file;
}

async function librarySources(sourceDir: string, manifest: Record<string, Json>, entries?: string[]) {
  const selected = selectModules(manifest, entries);
  const sources = new Map<string, string>();
  for (const [key, target] of Object.entries(selected)) {
    if (typeof target !== "string" || !target.startsWith("./") || !/(?<!\.d)\.m?ts$/.test(target)
      || /(?:^|[/\\])(?:\.\.?|node_modules)(?:[/\\]|$)/i.test(target.slice(2))) {
      throw new Error("exports." + key + "：需要指向项目内 .ts 或 .mts 的简单入口");
    }
    sources.set(key, await libraryFile(sourceDir, target, "exports." + key));
  }
  if (!sources.size || entries && entries.length !== sources.size) throw new Error("entries：需要非空且不重复的源码入口");
  return sources;
}

// 让编译器在原项目的解析环境中读取生成的声明，保留 exports、子路径和纯类型引用的语义。
// 只移动已内联模块的导入节点，不改同名的字符串字面量类型或注释。
async function inlineTypes(compiler: string, config: string, outputs: Map<string, string>, packages: NonNullable<LibraryOptions["packages"]>) {
  const load = createRequire(compiler);
  const { API } = load("typescript/unstable/sync") as typeof import("typescript/unstable/sync");
  const { isStringLiteral } = load("typescript/unstable/ast") as typeof import("typescript/unstable/ast");
  const declarations = new Map<string, string>();
  for (const [source, file] of outputs) {
    if (!await regularFile(file)) continue;
    declarations.set(source, await readFile(file, "utf8"));
  }
  const api = new API({ fs: { readFile: path => declarations.get(resolve(path)) } });
  try {
    using snapshot = api.updateSnapshot({ openProjects: [config] });
    const project = snapshot.getProject(config);
    if (!project) throw new Error("library：无法读取声明项目 " + config);
    for (const source of declarations.keys()) {
      const file = project.program.getSourceFile(source);
      if (!file || file.text !== declarations.get(source)) throw new Error(source + "：编译器未读取生成的声明");
      const out = outputs.get(source)!;
      let text = file.text;
      // import() 类型与静态导入、再导出的收集顺序不一定是源码顺序。
      for (const node of file.imports.toSorted((a, b) => b.pos - a.pos)) {
        if (!isStringLiteral(node) || packages[packageId(node.text)] !== "inline") continue;
        const target = project.checker.getSymbolAtLocation(node)?.declarations[0]?.resolve()?.getSourceFile();
        const path = target && resolve(target.fileName);
        const dest = path && declarations.has(path) && outputs.get(path);
        if (!dest) {
          throw new Error(source + "：未生成内联依赖 " + node.text + " 的声明，请检查 tsconfig 的声明输入");
        }
        const spec = relative(dirname(out), dest).split(sep).join("/").replace(/\.d\.(m?)ts$/, ".$1js");
        text = text.slice(0, node.getStart()) + JSON.stringify(spec.startsWith("../") ? spec : "./" + spec) + text.slice(node.end);
      }
      if (text !== file.text) await writeFile(out, text);
    }
  } finally {
    api.close();
  }
}

async function declarations(sourceDir: string, stage: string, sources: string[], { tsconfig, packages = {} }: Pick<LibraryOptions, "tsconfig" | "packages">) {
  const base = tsconfig === undefined ? undefined : await libraryFile(sourceDir, tsconfig, "tsconfig");
  const dir = base ? dirname(base) : sourceDir;
  // 源码使用构建插件的工具；单文件制品可使用作者项目安装的 TypeScript。
  let tsc: string;
  try {
    const path = createRequire(import.meta.url).resolve("typescript/package.json", { paths: [import.meta.dirname, sourceDir] });
    tsc = join(dirname(path), "bin", "tsc");
  } catch (cause) {
    throw new Error("library：请在作者项目安装 TypeScript 7 及对应平台的原生编译器", { cause });
  }
  async function run(config: string, ...args: string[]) {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [tsc, "-p", config, ...args], {
        cwd: sourceDir, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
      });
      return stdout;
    } catch (cause) {
      const detail = object(cause) && typeof cause.stdout === "string" ? cause.stdout.split(/\r?\n/).filter(line => !isAbsolute(line)).join("\n").trim() : "";
      throw new Error("library：类型生成失败，请检查 TypeScript、tsconfig 与入口" + (detail ? "\n" + detail : ""), { cause });
    }
  }

  const shown: unknown = base ? JSON.parse(await run(base, "--showConfig")) : {};
  const options = object(shown) && object(shown.compilerOptions) ? shown.compilerOptions : {};
  const rootDir = typeof options.rootDir === "string" ? resolve(dir, options.rootDir) : sourceDir;
  const inline = Object.values(packages).includes("inline");
  const configured = object(shown) && isStringArray(shown.files) ? shown.files.map(file => resolve(dir, file)) : [];
  // noResolve 项目自行列出声明依赖，其他项目只从所选入口展开。
  const files = new Set(options.noResolve ? [...sources, ...configured] : sources);
  // 临时配置不在项目目录中，恢复作者目录向上可见的类型包。
  const typeRoots: string[] = [];
  for (let path = dir;; path = dirname(path)) {
    typeRoots.push(join(path, "node_modules", "@types"));
    if (dirname(path) === path) break;
  }
  const config = join(stage, "tsconfig.json");
  const types = join(stage, "package", "types");
  const settings = {
    extends: base, files: [...files], include: [],
    compilerOptions: {
      // 默认外置依赖。按 node_modules 下的包路径解析类型，不把链接的兄弟包当作作者的根外源码。
      ...(base ? {} : { module: "NodeNext", target: "ES2024", preserveSymlinks: !inline }),
      typeRoots: options.typeRoots === undefined ? typeRoots : undefined,
      rootDir, declaration: true, emitDeclarationOnly: true, noEmit: false, noEmitOnError: true, noCheck: true,
      outDir: types, declarationDir: types, incremental: true, tsBuildInfoFile: join(stage, "types.tsbuildinfo"),
      stripInternal: true, rewriteRelativeImportExtensions: true,
    },
  };
  await writeFile(config, JSON.stringify(settings));
  // noCheck 下 tsc 可能按 ../ 写出根外源码的声明；先检查含纯类型导入的完整输入。
  const outputs = new Map<string, string>();
  const originals = new Map<string, string>();
  for (const path of (await run(config, "--listFilesOnly")).split(/\r?\n/)) {
    if (!path) continue;
    const source = resolve(sourceDir, path);
    const local = relativeWithin(rootDir, source);
    // tsc 会引用而不重发已有声明。按源码相对位置补齐本项目的输入，不复制编译器或依赖的声明。
    if (/\.d\.[cm]?ts$/i.test(path)) {
      const file = relativeWithin(sourceDir, source);
      if (local && file && !file.split(sep).includes("node_modules")) originals.set(file, join(types, local));
      continue;
    }
    if (!local) throw new Error(path + "：声明源码超出 tsconfig rootDir " + rootDir);
    outputs.set(source, join(types, local.replace(/\.(m?ts)$/, ".d.$1")));
  }
  // 包名解析到的源码默认只参与类型解析。把作者选中且入口实际引用的源码列为声明入口，
  // 让 tsc 同时生成链接包的声明，不把 tsconfig 中其他入口一并交付。
  if (inline && !options.noResolve) {
    for (const file of configured) if (outputs.has(file)) files.add(file);
    if (files.size !== settings.files.length) await writeFile(config, JSON.stringify({ ...settings, files: [...files] }));
  }
  await run(config);
  for (const [file, target] of originals) {
    const source = await libraryFile(sourceDir, file, "library 声明");
    await cp(source, target, { force: false, errorOnExist: true });
    outputs.set(source, target);
  }
  if (inline) await inlineTypes(tsc, config, outputs, packages);
  const paths = new Map<string, string>();
  for (const source of sources) {
    const file = outputs.get(source);
    if (!file || !await regularFile(file)) throw new Error(source + "：未生成入口声明，请检查 tsconfig 和 rootDir");
    paths.set(source, "./types/" + relative(types, file).split(sep).join("/"));
  }
  return { rootDir, paths, tsconfig: base };
}

function packageId(spec: string) {
  return spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
}

function bundlePolicy(manifest: Record<string, Json>, packages: LibraryOptions["packages"] = {}) {
  const dependencies = new Set([manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]
    .flatMap(group => object(group) ? Object.keys(group) : []));
  for (const [id, mode] of Object.entries(packages)) {
    if (!dependencies.has(id) || (mode !== "inline" && mode !== "external")) throw new Error("packages." + id + "：需要已声明的运行依赖和有效处理方式");
  }
  const external = [...dependencies].filter(id => packages[id] !== "inline");
  return { dependencies, external, packages, usedExternal: new Set<string>() };
}

async function bundle(sourceDir: string, source: string, target: string,
  { rootDir, tsconfig }: Awaited<ReturnType<typeof declarations>>, policy: ReturnType<typeof bundlePolicy>) {
  const { dependencies, external, packages } = policy;
  await mkdir(dirname(target), { recursive: true });
  const info = await compile(sourceDir, source, target, source, "library", external, tsconfig);
  await unlink(target + ".json");
  function local(file: string) {
    const path = relativeWithin(sourceDir, resolve(sourceDir, file));
    return path !== undefined && !path.split(sep).includes("node_modules");
  }
  for (const { from, spec, to } of info.bundledImports) {
    if (!local(from) || isBuiltin(spec)) continue;
    if (/^(?:[./\\]|#)/.test(spec) || isAbsolute(spec)) {
      if (to.split(/[/\\]/).includes("node_modules")) throw new Error(from + "：请用包名导入依赖 " + spec);
      continue;
    }
    const id = packageId(spec);
    if (!dependencies.has(id)) throw new Error(from + "：作者项目未声明依赖 " + id);
    if (packages[id] !== "inline") throw new Error(from + "：作者项目依赖需要显式指定 inline " + id);
  }
  for (const { from, spec } of info.externalImports) {
    const id = packageId(spec);
    if (!dependencies.has(id)) throw new Error(from + "：外部依赖未声明 " + id);
    if (from.split(/[/\\]/).includes("node_modules")) throw new Error(from + "：内联依赖不能改变外部依赖的解析位置 " + id);
    policy.usedExternal.add(id);
  }
  const files = info.inputs.map(file => resolve(sourceDir, file));
  for (const file of files) {
    const actual = await realpath(file);
    if (relativeWithin(rootDir, actual) === undefined && !actual.split(sep).includes("node_modules")) {
      throw new Error(file + "：源码超出 tsconfig rootDir");
    }
    await checkLoads(actual, true, "library");
  }
  return files;
}

// 目录交付不经过 planPack。只检查实际写出的数据，避免 JSON.stringify 把非有限数改成 null。
// 不用递归、replacer 或逐层缩进，以免深层元数据耗尽调用栈或成倍放大输出。
function libraryManifestText(manifest: Record<string, unknown>, directory: string) {
  const pending: (Record<string, unknown> | unknown[])[] = [manifest];
  while (pending.length) {
    const group = pending.pop()!;
    for (const value of Array.isArray(group) ? group : Object.values(group)) {
      if (Array.isArray(value) || object(value)) pending.push(value);
      else if (typeof value === "number" && !Number.isFinite(value)) {
        throw new Error(join(directory, "package.json") + "：不能写入非有限数");
      }
    }
  }
  return JSON.stringify(manifest) + "\n";
}

// 编译源码入口；pnpm 的选文件、静态文件和最终归档由调用方负责。
export async function buildLibrary(options: LibraryOptions) {
  const directory = requireDirectory(options);
  if (!isAbsolute(directory) || !isAbsolute(options.out)) throw new Error("library：directory 和 out 必须是绝对路径");
  const sourceDir = await realpath(directory), out = resolve(options.out);
  const manifest = await readJson(join(sourceDir, "package.json"));
  if (!object(manifest)) throw new Error("package.json：需要包清单对象");
  const name = packageName(manifest.name, "package.json name");
  const version = options.version ?? manifest.version;
  if (!exactVersion(version)) throw new Error("library：需要精确版本");
  const sources = await librarySources(sourceDir, manifest, options.entries);
  const policy = bundlePolicy(manifest, options.packages);
  await checkDirectory(out, relativeWithin(sourceDir, out) === undefined ? out : sourceDir);
  await mkdir(out, { recursive: true });
  if ((await readdir(out)).length) throw new Error("library：输出目录必须为空 " + out);

  await using stage = await mkdtempDisposable(join(tmpdir(), "jr-library-"));
  const root = join(stage.path, "package");
  const types = await declarations(sourceDir, stage.path, [...new Set(sources.values())], options);
  const exports: Record<string, { types: string; import: string }> = {};
  const inputs: Record<string, string[]> = {};
  const built = new Map<string, { js: string; inputs: string[] }>();
  for (const [key, source] of sources) {
    let result = built.get(source);
    if (!result) {
      const js = source === sources.get(".") ? "./index.mjs" : "./js/entry-" + built.size + ".mjs";
      result = { js, inputs: await bundle(sourceDir, source, join(root, js), types, policy) };
      built.set(source, result);
    }
    exports[key] = { types: types.paths.get(source)!, import: result.js };
    inputs[key] = result.inputs;
  }
  const delivered: Record<string, unknown> = { ...manifest, type: "module", version, exports };
  if (Array.isArray(manifest.files)) delivered.files = [...manifest.files, "index.mjs", "js", "types"];
  if (exports["."]) {
    delivered.main = exports["."].import;
    delivered.types = exports["."].types;
  } else { delete delivered.main; delete delivered.types; }
  delete delivered.devDependencies;
  delete delivered.module;
  delete delivered.typings;
  delete delivered.typesVersions;
  removeInlinedDependencies(delivered, id => policy.packages[id] === "inline");
  await writeFile(join(root, "package.json"), libraryManifestText(delivered, sourceDir), { flag: "wx" });
  for (const file of await readdir(root)) {
    await cp(join(root, file), join(out, file), { recursive: true, force: false, errorOnExist: true });
  }
  return { name, version, entries: [...sources.keys()], inputs, exports, external: [...policy.usedExternal] };
}
