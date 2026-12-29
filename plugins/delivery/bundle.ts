import { hash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { absent, checkDirectory, relativeWithin } from "@just-run/paths";
import { readDocument } from "@just-run/dsl/document";
import { listEntries } from "@just-run/declarations/discovery";
import { entryFiles } from "@just-run/declarations/references";
import { selectAction } from "@just-run/declarations/resolution";
import { commandTarget } from "@just-run/cli/mounts";
import { checkDevMounts, deliveryFragments, excludedBinding } from "@just-run/build/composition";
import { optionalDirectory } from "@just-run/build/inputs";
import { readDescription } from "@just-run/declarations/artifact";
import { exactVersion, readDeliveryPortable } from "@just-run/sources/release";
import { isPackageRef } from "@just-run/sources/references";
import { deliveryDefinition, isDevBinding, readDeliveryDefinition, readAll, type FullManifest } from "@just-run/declarations/manifest";
import type { Binding } from "@just-run/contracts";
import { digest } from "@just-run/contracts/json";
import { child, object } from "@just-run/contracts/values";
import { findPackageManifest, resolvePackage, resolvePackageManifest } from "@just-run/sources/packages";
import { checkLoads, compile } from "@just-run/build/compile";
import { deliveryPath, installerMarker, writeArchive } from "./archive.ts";
import { installNode, prepareNode } from "./pnpm.ts";
import { stageReleases } from "./releases.ts";
import { parseDeliveryDocument, type ProjectInputs } from "./targets.ts";

export type BundleOptions = { jr: string; directory?: string; config?: string; bindings?: Record<string, "include" | "omit"> };

const archivePath = (path: string) => path.split(sep).join("/");
const installerSuffix = Buffer.from(installerMarker);

// 只接收明确选定的包内路径。每一级均不能经过源码目录中的符号链接。
function local(root: string, name: string) {
  if (!deliveryPath("files/" + name) || isAbsolute(name)) {
    throw new Error(name + "：需要项目内相对路径");
  }
  const path = resolve(root, name);
  if (!relativeWithin(root, path)) throw new Error(name + "：需要项目内文件");
  return path;
}

async function plainFile(root: string, path: string) {
  await checkDirectory(dirname(path), root);
  const info = await lstat(path);
  if (!info.isFile()) throw new Error(path + "：需要普通文件，不能使用符号链接");
  return info;
}

async function copy(root: string, path: string, dest: string) {
  await plainFile(root, path);
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(path, dest, constants.COPYFILE_EXCL);
}

// build.json 是发行构建的文件清单，不扫描或复制构建目录中的其他文件。
async function collectJR(source: string, target: string, includeBuildRecord = true) {
  const root = await realpath(source);
  const file = join(root, "build.json");
  await plainFile(root, file);
  const raw = await readFile(file);
  const report = parseDeliveryDocument(file, raw, "json");
  if (!object(report.files) || !object(report.resources)) throw new Error(root + "：需要完整的 build.json 文件和资源清单");
  const portable = readDeliveryPortable(report.deliveryPortable, file);
  const { files, resources } = report;
  if (!Object.hasOwn(files, "just-run.min.mjs")) throw new Error(root + "：build.json 缺少 JR 主入口摘要");
  for (const name of ["install.mjs", "app-start.mjs"]) {
    if (!Object.hasOwn(files, name) && !Object.hasOwn(resources, name)) throw new Error(root + "：build.json 缺少 " + name + " 摘要");
  }
  if (Object.keys(files).some(name => Object.hasOwn(resources, name))) throw new Error(root + "：build.json 的文件和资源路径冲突");
  for (const table of [files, resources]) for (const name of Object.keys(table)) {
    const record = table[name];
    if (name.toLowerCase() === "build.json") throw new Error(file + "：不能列出构建记录自身");
    if (!object(record) || typeof record.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(record.sha256)) throw new Error(name + "：构建摘要无效");
    const path = local(root, name);
    const info = await plainFile(root, path);
    const bytes = await readFile(path);
    if (hash("sha256", bytes) !== record.sha256) throw new Error(name + "：JR 构建摘要不符");
    if (name === "install.mjs" && !bytes.subarray(-installerSuffix.length).equals(installerSuffix)) {
      throw new Error(path + "：--jr 安装器不兼容，请重新构建 JR");
    }
    const dest = join(target, name);
    await mkdir(dirname(dest), { recursive: true });
    // 纯 JR 与从发行源安装使用同一权限约定。
    await writeFile(dest, bytes, { flag: "wx", mode: includeBuildRecord ? info.mode & 0o777 : 0o644 });
  }
  if (includeBuildRecord) await writeFile(join(target, "build.json"), raw, { flag: "wx" });
  return portable === true;
}

type PackageBinding = { alias: string; name: string; optional: boolean };
type DeliveredPackages = Record<string,
  | { package: string; disposition: "include"; source: string }
  | { package: string; disposition: "omit" }
>;

// 核对暂存区中的实际包和引用。递归验证各提供方自己的声明，只对根项目别名应用调用方选择。
async function checkPackageBindings({ stage, refs, installed, choices, manifests }: {
  stage: string; refs: Map<string, PackageBinding[]>; manifests: Set<string>;
  installed: Awaited<ReturnType<typeof installNode>>; choices: BundleOptions["bindings"];
}) {
  const { tables, omitted } = installed;
  const dependencies: DeliveredPackages = Object.create(null);
  const stageRoot = await realpath(stage);
  let packagesPortable = true;
  async function checkManifest(file: string, packageRoot: string) {
    const actual = await realpath(file);
    if (relativeWithin(packageRoot, actual) === undefined) throw new Error(file + "：包内项目引用越界");
    const path = archivePath(relative(stageRoot, actual));
    if (manifests.has(path)) return;
    manifests.add(path);
    const child = await readAll(actual);
    if (readDeliveryPortable(child.doc.deliveryPortable, actual) === false) packagesPortable = false;
    for (const [alias, ref] of Object.entries(child.refs)) {
      if (isPackageRef(ref)) {
        await checkRef(actual, { alias, name: ref.package, optional: ref.optional === true });
      } else {
        if (typeof ref !== "string" || isAbsolute(ref) || /^[a-z][\w+.-]*:/i.test(ref)) {
          throw new Error(actual + " plugins." + alias + "：离线包内项目需要包内相对清单或 package 引用");
        }
        await checkManifest(resolve(dirname(actual), ref), packageRoot);
      }
    }
  }
  async function checkRef(file: string, { alias, name, optional }: PackageBinding, root = false) {
    const choice = root && choices && Object.hasOwn(choices, alias) ? choices[alias] : undefined;
    const found = optional ? await findPackageManifest(file, name, tables) : await resolvePackageManifest(file, name, tables);
    const at = file + " plugins." + alias;
    if (!found) {
      if (!omitted.get(await realpath(dirname(file)))?.has(name)) {
        throw new Error(at + "：" + name + " 未安装，只有按锁省略的 optionalDependencies 可以缺席");
      }
      if (choice === "include") throw new Error(at + "：锁未交付 " + name + "，与 include 冲突");
    } else {
      if (choice === "omit") throw new Error(at + "：锁未省略 " + name + "，与 omit 冲突");
      await checkManifest(found.file, dirname(found.file));
    }
    if (root) dependencies[alias] = found
      ? { package: name, disposition: "include", source: archivePath(relative(stageRoot, found.file)) }
      : { package: name, disposition: "omit" };
  }
  for (const [file, entries] of refs) {
    for (const entry of entries) await checkRef(file, entry, file === join(stage, "project", "jr.yaml"));
  }
  return { dependencies, portable: packagesPortable };
}

// 只检查声明式运行入口，不执行作者模块。按交付副本解析命令和组合的槽位，
// 避免缺席的作者依赖参与选源，也不把普通输入里的 $ 键当成调用。
async function checkDevEntries(root: string, definition: FullManifest, omitted: string[]) {
  function required(name: string, at: string) {
    if (Object.hasOwn(definition.actions, name) || Object.hasOwn(definition.plugins, name)) return;
    const alias = omitted.find(key => name === key || name.startsWith(key + "."));
    if (alias) throw excludedBinding(at + " $" + name, alias);
  }
  if (definition.defaultAction) required(definition.defaultAction, definition.file + " defaultAction");
  const requests = new Set<string>();
  const commands = Object.keys(definition.cli).length ? await listEntries(definition, undefined, undefined, "cli") : [];
  for (const entry of commands) {
    if (entry.kind !== "cli" || entry.manifest !== definition.file) continue;
    if (!entry.targets && /\.ya?ml$/i.test(entry.entry)) requests.add(entry.entry);
    for (const binding of entry.targets?.values() ?? []) {
      if (binding.manifest !== definition.file) continue;
      const at = definition.file + " exports.cli." + entry.name;
      const target = commandTarget(binding.target, at);
      if (target.kind === "action") required(target.action, at);
      if (target.kind === "request") requests.add(resolve(dirname(definition.file), target.path));
    }
  }
  for (const [name, value] of [...Object.entries(definition.actions), ...Object.entries(definition.plugins)]) {
    if (Object.hasOwn(definition.refs, name)) continue;
    const module = object(value) ? value.module : value;
    if (typeof module === "string" && /\.ya?ml$/i.test(module)) requests.add(resolve(dirname(definition.file), module));
  }
  if (!requests.size) return;
  const { prepareRequest } = await import("@just-run/dsl/request");
  for (const file of requests) {
    if (!relativeWithin(root, file)) throw new Error(file + "：组合请求需要项目内文件");
    await plainFile(root, file);
    const expand = prepareRequest(await readDocument(file), { deferUnknown: true });
    const settings = new Map<string, Pick<Binding, "slots" | "callbacks" | "opaque">>([["input", {}]]);
    for (;;) {
      const { pending } = expand(settings);
      if (!pending) break;
      for (const name of pending) {
        required(name, file);
        settings.set(name, (await selectAction(definition, name)).settings);
      }
    }
  }
}

/** 收集到调用方持有的空 stage；失败时调用方负责移除 stage。 */
async function prepareBundle(stage: string, options: BundleOptions) {
  let dependencies: DeliveredPackages = {};
  const directory = optionalDirectory(options);
  if (directory === undefined) {
    if (options.config !== undefined) throw new Error("--config 需要 --in");
    if (options.bindings && Object.keys(options.bindings).length) throw new Error("bindings 需要 --in");
    const portable = await collectJR(options.jr, stage, false);
    const description = await readDescription(join(stage, "just-run.min.mjs"), "global-jr", []);
    if (!description || description.provider !== "just-run" || !exactVersion(description.version)) {
      throw new Error("JR 主入口缺少 just-run 精确版本描述，请使用完整构建");
    }
    const identity = { kind: "jr" as const, name: "just-run", version: description.version };
    return { identity, dependencies, archive: { portable } };
  }
  const sourceDir = await realpath(directory);
  const target = join(stage, "project");
  const jr = join(stage, "jr");
  await mkdir(target, { recursive: true });
  await mkdir(jr, { recursive: true });
  const jrPortable = await collectJR(options.jr, jr);
  const rootFile = join(sourceDir, "jr.yaml");
  await plainFile(sourceDir, rootFile);
  const rootDef = await readAll(rootFile);
  if (rootDef.doc.name === undefined) throw new Error(rootFile + "：应用需要声明 name，不能用目录名代替");
  if (!exactVersion(rootDef.version)) throw new Error(rootFile + "：应用需要精确版本");
  for (const [alias, choice] of Object.entries(options.bindings ?? {})) {
    if (choice !== "include" && choice !== "omit") throw new Error("bindings." + alias + "：需要 include 或 omit");
    if (!Object.hasOwn(rootDef.plugins, alias)) throw new Error("bindings." + alias + "：不是根项目的绑定");
    const ref = rootDef.refs[alias];
    if (!isDevBinding(rootDef.plugins[alias]) && (!ref || !isPackageRef(ref))) {
      throw new Error("bindings." + alias + "：只能选择开发绑定或根项目的包引用");
    }
    if (choice === "omit" && !isDevBinding(rootDef.plugins[alias]) && ref && isPackageRef(ref) && !ref.optional) {
      throw new Error("bindings." + alias + "：必需引用不能省略 " + ref.package);
    }
  }
  const rootDelivery = deliveryDefinition(rootDef, options.bindings);
  let appPortable = readDeliveryPortable(rootDef.doc.deliveryPortable, rootFile) === true;
  const packages = new Set<string>();
  const projectPath = (file: string) => "project/" + archivePath(relative(sourceDir, file));
  const projects = new Map<string, { declarationDigest: string; omitted: string[] }>();
  const fragments = deliveryFragments();
  const resourceDirs = new Set<string>();
  const files = new Set<string>();
  const declaredFiles = new Set<string>();
  const modules = new Set<string>();
  const external = new Set<string>();
  const packageRefs = new Map<string, PackageBinding[]>();
  const work = await mkdtemp(join(tmpdir(), "jr-bundle-analysis-"));
  const packageDirs = new Set<string>();
  const omittedDevPackages = new Set<string>();
  const includedDevPackages = new Set<string>();
  function sourcePath(file: string, path: string) {
    if (isAbsolute(path) || /[\\:]/.test(path)) throw new Error(path + "：需要项目内相对路径");
    return local(sourceDir, archivePath(relative(sourceDir, resolve(dirname(file), path))));
  }
  function runtimeFiles(file: string) {
    return entryFiles((_, path, kind, phase) => {
      if (phase === "build") return;
      if (kind === "module") modules.add(sourcePath(file, path));
      if (kind === "data") declaredFiles.add(sourcePath(file, path));
    });
  }
  async function add(path: string) {
    if (files.has(path) || resourceDirs.has(path)) return;
    const rel = archivePath(relative(sourceDir, path));
    // 现场文件和隐藏配置不能被资源目录意外包含；锁由各自的收集入口处理。
    if (rel.split("/").some(p => p.startsWith(".") || /^(?:node_modules|jr\.lock|pnpm-workspace\.yaml)$/i.test(p))
      || /^(?:data|settings|cache|dist)(?:\/|$)/i.test(rel) || /(?:^|[._/-])(?:secret|credential|token)(?:[._/-]|$)/i.test(rel)) {
      throw new Error(rel + "：资源包含现场配置、凭据、缓存或保留路径");
    }
    await checkDirectory(dirname(path), sourceDir);
    const st = await lstat(path);
    if (st.isDirectory()) {
      resourceDirs.add(path);
      for (const name of await readdir(path)) await add(join(path, name));
    } else if (st.isFile()) files.add(path);
    else throw new Error(rel + "：需要普通文件或目录，不能使用符号链接");
  }
  async function manifest(file: string, releases?: Awaited<ReturnType<typeof stageReleases>>) {
    const path = projectPath(file);
    if (projects.has(path)) return;
    await add(file);
    const source = file === rootDef.file ? rootDef : await readAll(file);
    const def = file === rootDef.file ? rootDelivery : deliveryDefinition(source);
    const omitted = Object.keys(source.plugins).filter(alias => !Object.hasOwn(def.plugins, alias));
    if (omitted.length) checkDevMounts(source, file === rootDef.file ? options.bindings : undefined);
    // 只替换已锁定的发行绑定。根清单的其他字段即使间接引用这些绑定，也不能跟着改义。
    let expected = def.doc;
    if (releases?.aliases.size) {
      const staged = deliveryDefinition(releases.definition, options.bindings);
      const plugins = { ...def.plugins };
      for (const alias of releases.aliases) plugins[alias] = staged.plugins[alias];
      expected = { ...def.doc, plugins };
    }
    projects.set(path, { declarationDigest: digest(expected), omitted });
    for (const [alias, ref] of Object.entries(source.refs)) {
      if (isPackageRef(ref) && isDevBinding(source.plugins[alias])) {
        if (Object.hasOwn(def.plugins, alias)) includedDevPackages.add(ref.package);
        else omittedDevPackages.add(ref.package);
      }
    }
    // 子项目清单可以改名或通过 $merge 声明限制，不能只按归档中的文件名判断。
    if (file !== rootDef.file && readDeliveryPortable(def.doc.deliveryPortable, file) === false) appPortable = false;
    if (file !== rootDef.file && ("artifacts" in def.doc || "versions" in def.doc)) {
      throw new Error(file + "：发行清单需要根项目的 JR 发行锁条目，不能作为本地源码收集");
    }
    if (def.settings) {
      const { value } = def.settings;
      if (object(value) && typeof value.schema === "string") {
        const schema = sourcePath(file, value.schema);
        await plainFile(sourceDir, schema);
        await add(schema);
      }
      const { readSettingsDeclaration } = await import("@just-run/declarations/settings");
      readSettingsDeclaration(def.settings);
      if (object(value) && value.id === undefined) await add(join(dirname(file), "package.json"));
    }
    const refs: PackageBinding[] = [];
    const locals = new Map<string, string>();
    for (const [alias, ref] of Object.entries(def.refs)) {
      if (releases?.aliases.has(alias)) continue;
      if (isPackageRef(ref)) refs.push({ alias, name: ref.package, optional: ref.optional === true });
      else {
        if (typeof ref !== "string" || isAbsolute(ref) || /^[a-z][\w+.-]*:/i.test(ref)) throw new Error(file + "：" + alias + " 需要根项目的 JR 发行锁或项目内源码");
        const dependency = sourcePath(file, ref);
        await manifest(dependency);
        locals.set(alias, dependency);
      }
    }
    fragments.add(def, locals);
    if (refs.length) packageRefs.set(join(stage, path), refs);
    if (def.doc.resources !== undefined) {
      if (!Array.isArray(def.doc.resources)) throw new Error(file + "：部署只支持显式 resources 路径数组");
      for (const p of def.doc.resources) {
        if (typeof p !== "string" || isAbsolute(p) || p.includes("\\") || p.split("/").includes("..")) throw new Error(file + "：资源需要项目内相对路径");
        await add(sourcePath(file, p));
      }
    }
    // 只收运行入口和直接引用的请求、契约。清单依赖已按别名处理，不能按 module 拼写再编译一次。
    const { action, commands } = runtimeFiles(file);
    commands(def.cli);
    for (const [name, entry] of Object.entries(def.actions)) action(entry, child("/exports/actions", name));
    for (const [alias, entry] of Object.entries(def.plugins)) {
      if (!Object.hasOwn(def.refs, alias)) action(entry, child("/plugins", alias));
    }
  }
  try {
    const releases = await stageReleases(sourceDir, target, rootDelivery);
    await manifest(rootDef.file, releases);
    await fragments.capture({
      visit(file, pointer, value) {
        runtimeFiles(file).fragment(value, pointer);
      },
    });
    if (releases) {
      files.delete(rootDef.file);
      await writeFile(join(target, "jr.yaml"), releases.manifest, { flag: "wx" });
    }
    for (const path of declaredFiles) {
      await plainFile(sourceDir, path);
      await add(path);
    }
    for (const module of modules) {
      await plainFile(sourceDir, module);
      const info = await compile(sourceDir, module, join(work, modules.size + "-" + hash("sha256", module) + ".mjs"), module, "package");
      for (const spec of info.external) external.add(spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/"));
      if (info.convert) throw new Error(module + "：部署源码必须使用 Node 可直接加载的 JS 模块和完整扩展名");
      for (const input of info.inputs) {
        const path = resolve(sourceDir, input);
        await add(path);
        await checkLoads(path, false);
        // Node 用最近的 package.json 解释 .js 和 imports；不能丢掉嵌套包边界。
        for (let dir = dirname(path); dir !== sourceDir; dir = dirname(dir)) {
          if (relativeWithin(sourceDir, dir) === undefined) throw new Error(path + "：模块越出项目");
          if (packageDirs.has(dir)) break; // 上次已查到项目根。
          packageDirs.add(dir);
          const manifest = join(dir, "package.json");
          const info = await lstat(manifest).catch(absent);
          if (!info) continue;
          await plainFile(sourceDir, manifest);
          const pkg = parseDeliveryDocument(manifest, await readFile(manifest), "json");
          for (const key of ["dependencies", "optionalDependencies", "peerDependencies"]) {
            if (pkg[key] !== undefined && (!object(pkg[key]) || Object.keys(pkg[key]).length)) {
              throw new Error(manifest + "：暂不支持嵌套源码包的独立依赖");
            }
          }
          await add(manifest);
          packages.add(projectPath(manifest));
        }
      }
    }
    const config = options.config;
    if (config !== undefined) await add(local(sourceDir, config));
    const pkg = join(sourceDir, "package.json");
    // 共享的直接包或源码导入仍由运行路径需要，不能按一个被排除的别名删掉。
    for (const refs of packageRefs.values()) for (const ref of refs) {
      if (omittedDevPackages.has(ref.name)) includedDevPackages.add(ref.name);
    }
    for (const name of external) if (omittedDevPackages.has(name)) includedDevPackages.add(name);
    for (const name of includedDevPackages) omittedDevPackages.delete(name);
    const node = await lstat(pkg).catch(absent)
      ? await prepareNode(sourceDir, target, { omit: omittedDevPackages, include: includedDevPackages, work }) : undefined;
    if (node) {
      files.delete(pkg);
      files.delete(join(sourceDir, "pnpm-lock.yaml"));
      for (const path of node.tarballs) files.delete(join(sourceDir, path));
    } else if (external.size || packageRefs.size) {
      throw new Error("项目缺少 package.json 和 pnpm-lock.yaml");
    }
    for (const path of files) await copy(sourceDir, path, join(target, relative(sourceDir, path)));
    function checkDeclaration(name: string, definition: FullManifest, expected: string) {
      if (digest(definition.doc) !== expected) {
        throw new Error(name + "：交付清单展开结果发生变化，请核对引用的清单或数据文件中的声明");
      }
    }
    // 包清单和锁已定稿。即使 JR 清单本身无需改写，数据引用也可能已改变。
    let lastRewrite: string | undefined;
    for (const [name, project] of projects) {
      const delivered = join(stage, name);
      let manifest;
      try {
        manifest = await readDeliveryDefinition(delivered, name === "project/jr.yaml" ? options.bindings : undefined);
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : "清单无效";
        throw new Error(name + "：无法展开交付清单，请核对引用的数据文件并将需要分发的文件列入 resources；" + reason, { cause });
      }
      if (manifest.stripped) {
        await writeFile(delivered, JSON.stringify(manifest.raw));
        lastRewrite = name;
      } else checkDeclaration(name, manifest.definition, project.declarationDigest);
    }
    // 正文不含 defs。即使提供方原文未变，片段引用的其他清单也可能刚被改写。
    for (const source of fragments.files()) {
      await fragments.check({ source, file: resolve(stage, projectPath(source)) });
    }
    const inputs: ProjectInputs = { manifests: new Set(projects.keys()), packages };
    if (node) {
      const installed = await installNode(target, work, node);
      for (const name of external) await resolvePackage(join(target, "jr.yaml"), name, installed.tables);
      const checked = await checkPackageBindings({ stage, refs: packageRefs, installed, choices: options.bindings, manifests: inputs.manifests });
      dependencies = checked.dependencies;
      appPortable &&= checked.portable;
    }
    // 内联后保留的 defs 要重新计入预算，先读的清单也可能引用后来改写的文件。
    for (const [name, { declarationDigest, omitted }] of projects) {
      if (!lastRewrite && !omitted.length) continue;
      const definition = await readAll(join(stage, name));
      checkDeclaration(name, definition, declarationDigest);
      if (omitted.length) await checkDevEntries(target, definition, omitted);
      if (name === lastRewrite) lastRewrite = undefined;
    }
    await copy(jr, join(jr, "app-start.mjs"), join(stage, "start.mjs"));
    await mkdir(join(stage, "defaults"), { recursive: true });
    await writeFile(join(stage, "defaults", "deployment.json"), JSON.stringify(config === undefined ? {} : { config }) + "\n", { flag: "wx" });
    const { validateSite } = await import("./site.ts");
    await validateSite(stage);
    const identity = { kind: "app" as const, name: rootDef.name, version: rootDef.version };
    return { identity, dependencies, archive: { portable: jrPortable && appPortable, inputs } };
  } finally { await rm(work, { recursive: true, force: true }); }
}

export async function collectBundle(stage: string, options: BundleOptions) {
  const { identity, dependencies } = await prepareBundle(stage, options);
  return { ...identity, dependencies };
}

export async function bundle(output: string, options: BundleOptions) {
  const out = resolve(output);
  const temp = await mkdtemp(join(tmpdir(), "jr-bundle-"));
  try {
    const stage = join(temp, "stage");
    await mkdir(stage);
    const { identity, dependencies, archive } = await prepareBundle(stage, options);
    // 归档写到输出目录内的独占临时目录，成功后才以不覆盖的硬链接发布。
    const publish = await mkdtemp(join(dirname(out), ".jr-bundle-"));
    try {
      const candidate = join(publish, "archive.mjs");
      const installer = join(stage, identity.kind === "jr" ? "install.mjs" : "jr/install.mjs");
      await writeArchive(installer, stage, candidate, identity, archive);
      await link(candidate, out);
    } finally { await rm(publish, { recursive: true, force: true }); }
    return { file: out, ...identity, dependencies };
  } finally { await rm(temp, { recursive: true, force: true }); }
}
