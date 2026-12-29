import { constants } from "node:fs";
import { copyFile, mkdir, mkdtempDisposable, readdir, readFile, realpath, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { sameLocation } from "@just-run/paths/location";
import { stringify } from "yaml";
import { asJson, digest } from "@just-run/contracts/json";
import { nested } from "@just-run/contracts/slots";
import { checkSchemas } from "@just-run/schema";
import { bindingOptions } from "@just-run/actions/read";
import { moduleParts } from "@just-run/contracts";
import { readDocument, readJson } from "@just-run/dsl/document";
import { checkRuntime, exactVersion } from "@just-run/sources/release";
import { isPackageRef, type DependencyRef } from "@just-run/sources/references";
import { isDevBinding, readDeliveryDefinition, readAll, type FullManifest } from "@just-run/declarations/manifest";
import { serviceEntries } from "@just-run/declarations/services";
import { text, isStringArray, object, plainObject, type Binding, type Json } from "@just-run/contracts";
import { packageName } from "@just-run/sources/package-name";
import { resolvePackage, type PackageTables } from "@just-run/sources/packages";
import { packFiles, planPack, readPackedManifestBytes } from "@just-run/pnpm";
import { selectCommands } from "@just-run/declarations/commands";
import { findDependencySource } from "@just-run/sources/resolve";
import { listEntries } from "@just-run/declarations/discovery";
import { selectAction } from "@just-run/declarations/resolution";
import { expandManifest, resourceFragment } from "@just-run/dsl";
import { commandReference, commandTarget } from "@just-run/cli/mounts";
import { commandPath, isInlineCommand } from "@just-run/cli/syntax";
import { commandOrigin } from "@just-run/cli/tree";
import { checkBundledResolve, checkLoads, compile } from "./compile.ts";
import { declarationOptions } from "./declaration.ts";
import { checkDevMounts, deliveryFragments, excludedBinding, localCommands, type BindingChoices } from "./composition.ts";
import { documentMapper, stageResources } from "./resources.ts";
import { removeInlinedDependencies } from "./module-entries.ts";
import { selectPackageModules, stageModules } from "./package-modules.ts";
import { withVersion } from "./version.ts";

type PackPlan = Awaited<ReturnType<typeof planPack>>;

function projectManifestError(file: string, cause: unknown) {
  const reason = cause instanceof Error ? cause.message : "清单无效";
  return new Error(file + "：包内清单生成失败，" + reason, { cause });
}

async function stagePackage(stage: string, sources: PackPlan["sources"]) {
  // 只复制 pnpm 选中的素材，不递归复制作者目录，也不从归档中取文件。
  const root = join(stage, "package");
  await mkdir(root);
  const directories = new Set([root]);
  for (const [path, source] of sources) {
    if (path === "package.json") continue;
    const target = join(root, path);
    const parent = dirname(target);
    if (!directories.has(parent)) {
      await mkdir(parent, { recursive: true });
      directories.add(parent);
    }
    await copyFile(source, target, constants.COPYFILE_EXCL);
  }
  return root;
}

type PreparedManifest = { source: string; file: string; declarationDigest: string; raw?: Json };

async function packDirectory(root: string, { packed, sources }: PackPlan, archive: string, { projects, fragments }: {
  projects: readonly PreparedManifest[]; fragments: ReturnType<typeof deliveryFragments>;
}) {
  const expected = new Set<string>();
  for (const item of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (item.isDirectory()) continue;
    const path = relative(root, join(item.parentPath, item.name)).split(sep).join("/");
    if (!item.isFile()) throw new Error(path + "：插件包需要普通文件");
    expected.add(path);
  }
  // 仅为本次生成的模块、声明和显式资源追加准确路径，不放宽作者目录的选取范围。
  if (Array.isArray(packed.files)) {
    const declared = new Set(packed.files);
    const added = [...expected].filter(path => !sources.has(path) && !declared.has(path));
    packed.files = packed.files.concat(added.sort());
  }
  const packageFile = resolve(root, "package.json");
  await writeFile(packageFile, JSON.stringify(packed) + "\n");
  async function checkManifest({ source, file, declarationDigest, raw }: PreparedManifest, onRead?: (path: string) => void) {
    try {
      const document = raw ?? await readDocument(file);
      const expanded = expandManifest(document, file, onRead);
      // 引用仍能展开，不代表取到的还是制包时核对过的模块、契约和绑定。
      if (digest(expanded) !== declarationDigest) {
        throw new Error("交付声明已改变，请检查 package.json 或其他清单中的引用目标");
      }
      await fragments.check({ source, file, raw: document, onRead });
      return document;
    } catch (cause) {
      throw projectManifestError(relative(root, file), cause);
    }
  }
  // 未改写的清单也可能引用已被移除的子项目字段。等所有项目和资源定稿后一起核对。
  const packageReaders: PreparedManifest[] = [];
  for (const project of projects) {
    let readsPackage = false;
    const raw = await checkManifest(project, path => {
      if (sameLocation(packageFile, path)) readsPackage = true;
    });
    if (readsPackage) packageReaders.push({ ...project, raw });
  }
  const result = await packFiles(root, archive);
  if (result.name !== packed.name || result.version !== packed.version) throw new Error(root + "：打包后名称或版本不一致");
  for (const path of expected) {
    if (!result.files.has(path)) throw new Error(result.name + "：插件包缺少 " + path + "，请检查 package.json 的 files 和忽略规则");
  }
  for (const path of result.files) {
    if (!expected.has(path)) throw new Error(result.name + "：pnpm 收录了交付目录外的文件 " + path);
  }
  // pnpm 会重写包根清单，--json 只报告路径。仅当它是 JR 数据输入时，按归档原文复核相关项目。
  if (packageReaders.length) {
    await writeFile(packageFile, await readPackedManifestBytes(archive));
    for (const project of packageReaders) await checkManifest(project);
  }
}

// 只回填发现层已确认的本地目标。整组挂载 lib.ts#cli 和调用 ./lib.ts#cli 不能按路径合并。
function rewriteCommands(cli: Json, paths: Map<string, string>, docs?: ReturnType<typeof documentMapper>) {
  const module = (path: string) => paths.get(normalize(path)) ?? path;
  const call = (target: string) => target.startsWith("$") ? target : module(target);
  function command(value: Json, at: string): Json {
    if (typeof value === "string") return commandReference(value) ? value : call(value);
    if (!object(value)) return value;
    if (typeof value.call === "string") value.call = call(value.call);
    if (value.commands !== undefined || value.call !== undefined) docs?.entry(value, at);
    if (value.commands !== undefined) table(value.commands, at + ".commands");
    else if (value.call === undefined) for (const key of Object.keys(value)) {
      if (isInlineCommand(key)) value[key] = command(value[key], at + "." + key);
    }
    return value;
  }
  function table(value: Json, at: string, root = false) {
    if (!object(value)) return;
    if (Array.isArray(value.$merge)) return value.$merge.forEach(part => table(part, at, root));
    for (const key of Object.keys(value)) {
      const child = value[key];
      const path = root ? commandPath(key, key) : undefined;
      // 单词根签名带参数时，字符串是默认 call，不是挂载；不带参数时才允许脚本。
      if (path?.words.length === 1 && path.syntax && typeof child === "string") {
        value[key] = call(child);
      } else if (path?.words.length === 1 && !path.syntax && object(child) && typeof child.module === "string") {
        child.module = module(child.module);
        docs?.entry(child, at + "." + key);
      } else value[key] = command(child, at + "." + key);
    }
  }
  table(cli, "exports.cli", true);
}

export type PackOptions = {
  version?: string;
  dependencies?: Record<string, string>;
  packages?: Record<string, "inline" | "external">;
  entries?: { cli?: string[]; actions?: string[]; modules?: string[] };
  tsconfig?: string;
  bindings?: BindingChoices;
};

async function selectAuthorManifest(source: FullManifest | string, options: PackOptions) {
  const { entries, version } = options;
  if (entries && !entries.cli?.length && !entries.actions?.length) {
    if (!entries.modules?.length) throw new Error("entries：请至少选择一个公开入口");
    return;
  }
  const file = typeof source === "string" ? resolve(source, "jr.yaml") : source.file;
  const definition = typeof source !== "string" ? source
    : await regularFile(file) ? await readAll(file) : undefined;
  if (!definition) {
    if (entries?.cli?.length || entries?.actions?.length) throw new Error(file + "：所选 JR 入口需要项目清单");
    return;
  }
  // 只有私有绑定的清单也没有可挂载入口，不让它接管 Node 库的默认交付。
  if (!entries && !Object.keys(definition.actions).length && !Object.keys(definition.cli).length
    && !definition.doc.resources && !definition.settings) return;
  return version === undefined ? definition : withVersion(definition, version);
}

// 只选模块时，作者清单仍可声明随包资源。不要为此解析未选的绑定、动作或命令。
async function moduleResources(source: FullManifest | string, version?: string) {
  if (typeof source !== "string") return version === undefined ? source : withVersion(source, version);
  const file = resolve(source, "jr.yaml");
  if (!await regularFile(file)) return;
  const fields = resourceFragment(await readDocument(file), file, version);
  if (fields.resources !== undefined) return readAll(file, fields);
}

export async function packPlugin(source: FullManifest | string, args: string[], options: PackOptions = {}) {
  if (args.length > 1 || args[0] === "" || args[0]?.startsWith("-")) throw new Error("用法：pack [输出目录或 .tgz 文件]");
  const trial = options.version;
  if (trial !== undefined && !exactVersion(trial)) throw new Error("version：需要精确版本");
  const base = typeof source === "string" ? resolve(source) : dirname(source.file);
  await checkDirectory(base, base);
  const manifest = join(base, "package.json");
  if (!await regularFile(manifest)) throw new Error(manifest + "：缺少包清单");
  const authorManifest = await selectAuthorManifest(source, options);
  for (const [alias, choice] of Object.entries(options.bindings ?? {})) {
    if (!authorManifest) throw new Error("bindings：需要选择 JR 入口");
    const at = authorManifest.file + " plugins." + alias;
    if (!Object.hasOwn(authorManifest.plugins, alias)) throw new Error(at + "：未知绑定");
    if (!isDevBinding(authorManifest.plugins[alias])) throw new Error(at + "：pack 只能选择开发绑定");
    if (choice !== "include" && choice !== "omit") throw new Error(at + "：需要 include 或 omit");
    const ref = authorManifest.refs[alias];
    if (choice === "include" && ref && !await findDependencySource(authorManifest.file, alias, ref)) {
      throw new Error(authorManifest.file + " plugins." + alias + "：选入的依赖未安装");
    }
  }
  if (authorManifest) checkRuntime(authorManifest.doc.runtime, authorManifest.file);
  const pkg = await readJson(manifest);
  if (!object(pkg) || !exactVersion(pkg.version)) throw new Error(manifest + "：需要包名和精确版本");
  const name = packageName(pkg.name, manifest + " name");
  const version = trial ?? pkg.version;
  const out = args[0] ? resolve(args[0]) : join(base, "dist");
  const file = out.endsWith(".tgz") ? out : join(out, name.replace(/^@/, "").replace("/", "-") + "-" + version + ".tgz");
  const dir = dirname(file);
  await checkDirectory(dir, relativeWithin(base, dir) === undefined ? dir : base);
  if (await regularFile(file)) throw new Error(file + "：插件包已存在，请更换输出位置");

  const tables: PackageTables = new Map();
  if (options.dependencies !== undefined && !plainObject(options.dependencies)) throw new Error("dependencies：需要包名到精确版本的映射");
  const pins = Object.entries(options.dependencies ?? {});
  for (const [id, expected] of pins) {
    packageName(id, "dependencies");
    if (!exactVersion(expected)) throw new Error("dependencies." + id + "：需要精确版本");
    if (![pkg.dependencies, pkg.optionalDependencies].some(group => object(group) && Object.hasOwn(group, id))) {
      throw new Error(manifest + "：请在 dependencies 或 optionalDependencies 中声明运行依赖 " + id);
    }
    const actual = await resolvePackage(manifest, id, tables);
    if (actual.packageVersion !== expected) {
      throw new Error(`dependencies.${id}：安装版本 ${actual.packageVersion} 与指定版本 ${expected} 不一致`);
    }
  }

  await using temp = await mkdtempDisposable(join(tmpdir(), "jr-pack-"));
  const stage = temp.path;
  const archive = join(stage, "plugin.tgz");
  const plan = await planPack({ directory: base, manifest: pkg, metadataArchive: join(stage, "author.tgz") });
  const { packed } = plan;
  const moduleSelection = selectPackageModules({ author: pkg, packed, options });
  const moduleNames = Object.keys(moduleSelection.selected);
  if (!authorManifest && !moduleNames.length) throw new Error(base + "：没有可交付的公开入口");
  const dependencies = [packed.dependencies, packed.optionalDependencies]
    .filter((group): group is Record<string, Json> => object(group));
  function dependency(spec: string) {
    const id = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
    if (!dependencies.some(group =>
      Object.hasOwn(group, id) && typeof group[id] === "string" && group[id].trim())) {
      throw new Error(manifest + "：请在 dependencies 或 optionalDependencies 中声明运行依赖 " + id);
    }
    return id;
  }

  packed.version = version;
  for (const [id, expected] of pins) {
    dependency(id);
    for (const group of dependencies) if (Object.hasOwn(group, id)) group[id] = expected;
  }
  const inlineRoots = new Map<string, string>();
  for (const [id, choice] of Object.entries(options.packages ?? {})) {
    packageName(id, "packages");
    if (choice !== "inline" && choice !== "external") throw new Error("packages." + id + "：需要 inline 或 external");
    dependency(id);
    if (choice === "inline") inlineRoots.set(id, (await resolvePackage(manifest, id, tables)).root);
  }
  const externals = inlineRoots.size ? [...new Set([...dependencies, packed.peerDependencies, packed.devDependencies]
    .flatMap(group => object(group) ? Object.keys(group) : []).filter(id => !inlineRoots.has(id)))] : undefined;
  const root = await stagePackage(stage, plan.sources);
  // JR 清单可能从包清单读取版本。先写本次有效版本，和最终包一样不按元数据深度展开缩进。
  await writeFile(join(root, "package.json"), JSON.stringify(packed) + "\n", { flag: "wx" });
  const installed = join(base, "node_modules");
  const stagedModules = join(root, "node_modules");
  let installedRoot: string | undefined;
  if (externals !== undefined) {
    installedRoot = await realpath(installed);
    await symlink(installed, stagedModules, process.platform === "win32" ? "junction" : "dir");
  }

  async function included(from: string, path: string) {
    const source = resolve(from, path);
    if (isAbsolute(path) || !relativeWithin(root, source)) throw new Error(path + "：需要包内相对路径");
    await checkDirectory(dirname(source), root);
    if (!await regularFile(source)) throw new Error(name + "：插件包缺少 " + relative(root, source) + "，请检查 package.json 的 files 和忽略规则");
    return source;
  }

  const authorFile = (file: string) => relativeWithin(root, file) === undefined ? file : join(base, relative(root, file));
  const packageSources = new Map<string, ReturnType<typeof findDependencySource>>();
  function packageSource(owner: FullManifest, alias: string, ref: DependencyRef) {
    const file = authorFile(owner.file);
    const key = JSON.stringify([file, alias]);
    let found = packageSources.get(key);
    if (!found) packageSources.set(key, found = findDependencySource(file, alias, ref));
    return found;
  }

  const excluded = new Map<string, string[]>();
  type RequestBinding = Pick<Binding, "slots" | "callbacks" | "opaque" | "unavailable">;
  async function requestBinding(owner: FullManifest, name: string, at: string) {
    const aliases = Object.keys(owner.refs).filter(alias => name === alias || name.startsWith(alias + "."));
    if (!aliases.length && !Object.hasOwn(owner.actions, name) && !Object.hasOwn(owner.plugins, name)) {
      const skipped = excluded.get(authorFile(owner.file))?.find(alias => name === alias || name.startsWith(alias + "."));
      if (skipped) throw excludedBinding(at + " $" + name, skipped);
    }
    const absent: NonNullable<RequestBinding["unavailable"]>[] = [];
    for (const alias of aliases) {
      const ref = owner.refs[alias];
      if (isPackageRef(ref) && ref.optional && !await packageSource(owner, alias, ref)) absent.push({ alias, package: ref.package });
    }
    if (absent.length) {
      // 缺席保留这个名称，不能用同名本地动作或另一个候选别名接管。
      if (absent.length > 1 || aliases.length > 1 || Object.hasOwn(owner.actions, name)
        || Object.hasOwn(owner.plugins, name) && !Object.hasOwn(owner.refs, name)) {
        throw new Error(at + "：无法确定 $" + name + " 的可选绑定");
      }
      return { aliases, settings: { unavailable: absent[0] }, selected: undefined };
    }
    const selected = await selectAction(owner, name);
    const spec = selected.owner.actions[selected.name] ?? selected.owner.plugins[selected.name];
    const settings = object(spec) && "declaration" in spec
      ? await bindingOptions(declarationOptions(dirname(authorFile(selected.owner.file)), spec, selected.at),
        dirname(selected.owner.file), selected.at, selected.owner.limits)
      : selected.settings;
    return { aliases, settings, selected };
  }

  function requireAvailable(binding: RequestBinding, action: string, at: string) {
    if (binding.unavailable) {
      const { alias, package: pkg } = binding.unavailable;
      throw new Error(at + " $" + action + "：可选依赖 " + alias + "（" + pkg + "）未安装");
    }
  }

  // 裁剪和交付校验都按运行时识别的槽位区分调用与回调。缺席仅允许出现在回调占位。
  async function inspectRequest(file: string, owner: FullManifest, retain?: (binding: Awaited<ReturnType<typeof requestBinding>>) => Promise<void>) {
    const { prepareRequest } = await import("@just-run/dsl/request");
    const { rejectRelations } = await import("@just-run/execution/policy");
    const bindings = new Map<string, RequestBinding>([["input", {}]]);
    const expand = prepareRequest(await readDocument(file), { deferUnknown: true });
    const at = relative(root, file);
    for (;;) {
      const result = expand(bindings);
      rejectRelations(result.schedule, at + " 组合内部");
      if (!result.pending) {
        function visit(name: string, input: Json) {
          const binding = bindings.get(name)!;
          requireAvailable(binding, name, at);
          for (const call of nested(binding, input).values()) {
            if (!call.callback) visit(call.action, call.input);
          }
        }
        for (const task of result.tasks) visit(task.action, task.input);
        return;
      }
      for (const name of result.pending) {
        const binding = await requestBinding(owner, name, at);
        bindings.set(name, binding.settings);
        await retain?.(binding);
      }
    }
  }

  // 点名发现命令，并按请求展开器实际识别的动作、槽位和回调闭包保留声明。
  // JS 在运行时构造的动作名不在静态请求中，不能据此推测其他声明会被调用。
  async function selectedBindings(authorManifest: FullManifest, cliNames: Set<string>, actionNames: Set<string>) {
    const keep = new Set<string>();
    const local = localCommands(authorManifest, cliNames);
    const cli: Record<string, Json> = Object.create(null);
    for (const { signature, value } of local.values()) cli[signature] = value;
    const visited = new Set<string>();
    const requests = new Set<string>();
    async function request(path: string) {
      const file = await included(root, path);
      if (requests.has(file)) return;
      requests.add(file);
      await inspectRequest(file, authorManifest, retain);
    }
    async function retain({ aliases, selected }: Awaited<ReturnType<typeof requestBinding>>) {
      for (const alias of aliases) keep.add(alias);
      if (!selected || selected.owner.file !== authorManifest.file) return;
      keep.add(selected.name);
      if (visited.has(selected.name)) return;
      visited.add(selected.name);
      if (selected.module) {
        const { path, member } = moduleParts(selected.module, selected.at);
        if (!member && /\.ya?ml$/i.test(path)) await request(path);
      }
    }
    async function action(name: string) {
      const binding = await requestBinding(authorManifest, name, authorManifest.file);
      requireAvailable(binding.settings, name, authorManifest.file);
      await retain(binding);
    }
    for (const name of actionNames) await action(name);
    for (const name of cliNames) {
      const entries = await listEntries(authorManifest, undefined, name, "cli");
      if (!entries.length) throw new Error("entries.cli：未知入口 " + name);
      for (const entry of entries) {
        if (entry.kind !== "cli") continue;
        // 根表的整组转导只写实际命中的名字。改名、签名和树内挂载仍用原声明。
        if (!local.has(name)) {
          const alias = entry.tree?.[commandOrigin]?.alias;
          if (!alias) throw new Error("entries.cli：无法定位挂载来源 " + name);
          cli[name] = alias + "#cli/" + name;
        }
        if (!entry.tree) {
          const path = relative(base, entry.entry);
          if (/\.ya?ml$/i.test(path)) await request(path);
          continue;
        }
        for (const target of entry.targets.values()) {
          if (target.manifest !== authorManifest.file) continue;
          const ref = commandTarget(target.target, authorManifest.file);
          if (ref.kind === "action") await action(ref.action);
          else if (ref.kind === "request") await request(ref.path);
        }
      }
    }
    for (const alias of selectCommands({ ...authorManifest, cli }).imports.keys()) keep.add(alias);
    return { cli, keep };
  }

  const modules = new Map<string, { path: string; exports: string[] }>();
  const inputs = new Map<string, boolean>();
  const packages = new Set<string>();
  const boundPackages = new Set<string>();
  const inlined = new Set<string>();
  const deliveredEntries: { cli: string[]; actions: string[]; modules?: string[] } = { cli: [], actions: [] };
  if (moduleNames.length) deliveredEntries.modules = moduleNames;
  function recordInline(actual: string) {
    let matched = false;
    for (const [id, dependencyRoot] of inlineRoots) if (relativeWithin(dependencyRoot, actual) !== undefined) {
      inlined.add(id);
      matched = true;
    }
    return matched;
  }
  function localInput(path: string) {
    const local = relativeWithin(root, resolve(root, path));
    return local !== undefined && !local.split(sep).includes("node_modules");
  }
  async function prepareModule(source: string) {
    const known = modules.get(source);
    if (known) return known;
    const original = join(base, relative(root, source));
    const target = join(stage, modules.size + ".mjs");
    const info = await compile(root, source, target, original, "package", externals);
    let moduleInlined = false;
    const localInputs: string[] = [];
    const actualInputs = new Map<string, string>();
    for (const { from, spec, to } of info.bundledImports) {
      if (!localInput(from) || localInput(to)) continue;
      if (/^(?:[./\\]|[a-z]:)/i.test(spec)) {
        throw new Error(original + "：" + from + " 引用了包外文件 " + spec + "，请用包名导入已声明的内联依赖");
      }
      const id = dependency(spec);
      const expected = inlineRoots.get(id);
      if (!expected) throw new Error(original + "：未选择内联的依赖被编入 " + id);
      const actual = actualInputs.get(to) ?? await realpath(resolve(root, to));
      if (relativeWithin(expected, actual) === undefined) {
        throw new Error(original + "：" + from + " 编入的 " + id + " 不是声明的直接依赖实例");
      }
      actualInputs.set(to, actual);
    }
    for (const path of info.inputs) {
      if (localInput(path)) {
        localInputs.push(await included(root, path));
        continue;
      }
      if (!installedRoot) throw new Error(original + "：模块依赖越出插件包：" + path);
      const actual = actualInputs.get(path) ?? await realpath(resolve(root, path));
      if (recordInline(actual)) moduleInlined = true;
      else if (relativeWithin(installedRoot, actual) === undefined) {
        throw new Error(original + "：内联依赖越出已核对的依赖目录：" + path);
      }
      inputs.set(actual, true);
    }
    const merged = info.convert || moduleInlined;
    if (moduleInlined) checkBundledResolve(original, info.bundledResolve);
    if (merged) {
      for (const { from, spec } of info.externalImports) {
        // 把内联库的外部导入挪到插件入口会改用消费方解析，可能静默换成同名的其他实例。
        if (!localInput(from)) throw new Error(original + "：" + from + " 内联后无法保留外置依赖 " + spec + " 的解析位置");
      }
    }
    for (const spec of info.external) packages.add(dependency(spec));
    // 内联本身也会触发合并，必须检查跨目录文件的资源定位。
    for (const file of localInputs) inputs.set(file, inputs.get(file) || (merged && dirname(file) !== dirname(source)));
    // 保留可直接加载的 JS 原件。转换产物与原入口同目录，保持资源定位不变。
    let path = source;
    if (merged) {
      path = source + ".mjs";
      await copyFile(target, path, constants.COPYFILE_EXCL);
    }
    const result = { path, exports: info.exports };
    modules.set(source, result);
    if (merged) modules.set(path, result);
    return result;
  }

  async function prepareResources(owner: FullManifest, folder: string) {
    await using work = await mkdtempDisposable(join(stage, "prepare-"));
    const resources = await stageResources(owner, folder, work.path, ["package.json", "node_modules"], dir);
    const paths = Object.keys(resources.report);
    for (const key of paths) {
      const path = join(folder, key);
      const data = await readFile(join(work.path, "resources", key));
      if (await regularFile(path)) {
        if (!(await readFile(path)).equals(data)) throw new Error(key + "：生成资源与包内文件冲突");
      } else {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, data, { flag: "wx" });
      }
    }
    return { paths, sources: resources.sources };
  }

  const projects: PreparedManifest[] = [];
  const fragments = deliveryFragments();
  type CommandCheck = (target: string, mounted: boolean) => Promise<string>;
  const commandChecks = new Map<string, CommandCheck | undefined>();
  function entryNames(kind: "cli" | "actions", value: unknown) {
    if (isStringArray(value)) {
      const names = new Set(value);
      if (names.size === value.length) return names;
    }
    throw new Error("entries." + kind + "：需要不重复的入口名数组");
  }
  async function prepare(file: string) {
    // 递归前登记项目，绑定准备完毕后才能检查挂载到它的命令。
    if (commandChecks.has(file)) return;
    commandChecks.set(file, undefined);
    const primary = file === join(root, "jr.yaml");
    const author = authorFile(file);
    const original = primary && authorManifest ? authorManifest : await readAll(author);
    const choices = primary ? options.bindings : undefined;
    const { raw, definition: delivered, stripped } = await readDeliveryDefinition(file, choices);
    const keepDefs = !primary && Object.hasOwn(raw, "defs");
    const skipped = Object.keys(original.plugins).filter(alias => isDevBinding(original.plugins[alias]) && choices?.[alias] !== "include");
    if (skipped.length) excluded.set(author, skipped);
    // 作者侧资源和交付副本共用试版号；子项目仍按自己的清单定版。
    const override = primary && trial !== undefined && delivered.version !== version;
    const definition = override ? withVersion(delivered, version) : delivered;
    let rewrite = stripped || override;
    const { doc, refs, plugins, actions, limits } = definition;
    const services = serviceEntries(doc, file);
    if (primary && options.entries) {
      if (!object(doc.exports) || !Object.keys(actions).length && !Object.keys(definition.cli).length) {
        throw new Error(author + "：没有可交付的公开入口");
      }
      const cliNames = entryNames("cli", options.entries.cli ?? []);
      const actionNames = entryNames("actions", options.entries.actions ?? []);
      for (const name of actionNames) if (!Object.hasOwn(actions, name)) throw new Error("entries.actions：未知入口 " + name);
      checkDevMounts(original, choices, cliNames);
      // 发现时按作者目录定位依赖，但不能让未选入的开发绑定参与解析。
      const { cli, keep } = await selectedBindings({ ...definition, file: author }, cliNames, actionNames);
      for (const [alias, choice] of Object.entries(options.bindings ?? {})) if (choice === "include") keep.add(alias);
      definition.cli = doc.exports.cli = cli;
      for (const name of Object.keys(actions)) if (!actionNames.has(name)) {
        if (keep.has(name)) {
          if (Object.hasOwn(plugins, name)) throw new Error("entries.actions：内部动作名称冲突 " + name);
          plugins[name] = actions[name];
          if (!object(doc.plugins)) doc.plugins = plugins;
        }
        delete actions[name];
      }
      for (const name of Object.keys(plugins)) if (!keep.has(name)) {
        delete plugins[name];
        delete refs[name];
      }
      if (definition.defaultCli && !cliNames.has(definition.defaultCli)) { delete doc.defaultCli; definition.defaultCli = undefined; }
      if (definition.defaultAction && !Object.hasOwn(actions, definition.defaultAction)) { delete doc.defaultAction; definition.defaultAction = undefined; }
      const triggers = new Set<string>();
      for (const [name, service] of services) {
        if (service.actions.every(action => actionNames.has(action))) {
          for (const trigger of service.triggers) triggers.add(trigger);
        } else {
          if (object(doc.exports.services)) delete doc.exports.services[name];
          if (doc.defaultService === name) delete doc.defaultService;
        }
      }
      const rules = doc.exports.triggers;
      if (object(rules)) for (const name of Object.keys(rules)) if (!triggers.has(name)) delete rules[name];
      rewrite = true;
    } else checkDevMounts(original, choices);
    const folder = dirname(file);
    const locals = new Map<string, string>();
    // 只在检查时把包引用定位到作者安装的直接依赖，不将绝对路径写回交付声明。
    for (const [alias, ref] of Object.entries(refs)) {
      if (isPackageRef(ref)) {
        if (inlineRoots.has(ref.package)) throw new Error(author + " plugins." + alias + "：JR 项目引用不能内联 " + ref.package);
        boundPackages.add(ref.package);
        dependency(ref.package);
        const found = await packageSource(definition, alias, ref);
        if (found) refs[alias] = found.file;
      } else if (typeof ref === "string") {
        const child = await included(folder, ref);
        await prepare(child);
        locals.set(alias, authorFile(child));
      } else throw new Error(author + " plugins." + alias + "：插件包需要包内清单或 package 依赖");
    }
    fragments.add({ file: author, cli: definition.cli }, locals);
    let docs: ReturnType<typeof documentMapper> | undefined;
    if (doc.resources !== undefined) {
      // 交付副本只列实际文件。即使 pnpm 自动收录 README，也不能把它误认为声明的映射。
      const owner = { ...definition, file: author };
      const resources = await prepareResources(owner, folder);
      docs = documentMapper(owner, resources.sources);
      doc.documentation = docs.plugin(keepDefs);
      doc.resources = resources.paths;
      for (const [name, spec] of Object.entries(actions)) {
        if (object(spec)) docs.entry(spec, "exports.actions." + name);
      }
      rewrite = true;
    }
    // 必须从 pnpm 选出的副本读取，避免只在作者目录中存在的 Schema 随包丢失。
    if (definition.settings) {
      const { readSettingsDeclaration } = await import("@just-run/declarations/settings");
      readSettingsDeclaration(definition.settings);
    }
    for (const table of [plugins, actions]) {
      for (const [key, value] of Object.entries(table)) {
        if (table === plugins && refs[key]) continue;
        const at = author + " " + key;
        if (object(value) && "declaration" in value) {
          table[key] = asJson(declarationOptions(dirname(author), value, at), at);
          rewrite = true;
        }
        const spec = table[key];
        if (object(spec)) checkSchemas(await bindingOptions(spec, folder, at, limits), at);
      }
    }
    async function module(spec: string, action: boolean, mounted = false) {
      const { path, member } = moduleParts(spec, author);
      const source = await included(folder, path);
      if (!member && /\.ya?ml$/i.test(path)) {
        await inspectRequest(source, definition);
        return spec;
      }
      if (!/\.[cm]?[jt]s$/i.test(path)) throw new Error(spec + "：插件包需要 JS/TS 模块或 YAML 请求");
      const info = await prepareModule(source);
      if (!action && member) throw new Error(spec + "：命令模块不能指定导出");
      if (action && !info.exports.includes(member ?? "default")) throw new Error(spec + "：缺少导出 " + (member ?? "default"));
      if (info.path === source) return spec;
      if (mounted) throw new Error(author + "：" + spec + " 挂载片段需要转换，请改挂公开命令树或使用 Node 可直接加载的模块");
      rewrite = true;
      return "./" + relative(folder, info.path).split(sep).join("/") + (member ? "#" + member : "");
    }
    async function command(target: string, mounted: boolean) {
      const ref = commandTarget(target, author);
      if (ref.kind !== "action") return module(target, true, mounted);
      const binding = await requestBinding(definition, ref.action, author);
      requireAvailable(binding.settings, ref.action, author);
      return target;
    }
    commandChecks.set(file, command);
    for (const table of [plugins, actions]) {
      for (const [key, spec] of Object.entries(table)) {
        if (table === plugins && refs[key]) continue;
        if (object(spec)) spec.module = await module(text(spec.module, author + " " + key), true);
        else table[key] = await module(text(spec, author + " " + key), true);
      }
    }
    const entries = await listEntries(definition);
    // 包内子项目可以只提供显式挂载的源码片段，目标仍按其私有绑定检查。
    if (primary && !entries.length) throw new Error(author + "：没有可交付的公开入口");
    if (primary) for (const entry of entries) {
      deliveredEntries[entry.kind === "cli" ? "cli" : "actions"].push(entry.name);
    }
    if (definition.defaultCli && !entries.some(item => item.kind === "cli" && item.name === definition.defaultCli && item.tree)) {
      throw new Error(author + " defaultCli：需要已导出的命令树 " + definition.defaultCli);
    }
    const paths = new Map<string, string>();
    for (const entry of entries) {
      if (entry.kind !== "cli") continue;
      if (!entry.tree) {
        const path = relative(folder, entry.entry);
        const next = await module(path, false);
        if (next !== path) paths.set(normalize(path), next);
        continue;
      }
      for (const { manifest, target } of entry.targets.values()) {
        // 挂载只改公开名称，模块仍由声明它的项目交付。
        if (manifest !== file) {
          if (relativeWithin(root, manifest) !== undefined) {
            const check = commandChecks.get(manifest);
            if (!check) throw new Error(author + "：无可交付的挂载清单 " + relative(root, manifest));
            await check(target, true);
          }
          continue;
        }
        const next = await command(target, false);
        if (next !== target) paths.set(normalize(target), next);
      }
    }
    if (paths.size || docs) rewriteCommands(definition.cli, paths, docs);
    if (rewrite) {
      // 片段挂载仍按指针读取原始定义。
      let content: string;
      try {
        content = stringify(keepDefs ? { ...doc, defs: raw.defs } : doc);
      } catch (cause) {
        throw projectManifestError(author, cause);
      }
      await writeFile(file, content);
    }
    // 保留已验证的交付声明摘要，不保留展开树。只复用未改写的原文。
    projects.push({ source: author, file, declarationDigest: digest(doc), raw: rewrite ? undefined : raw });
  }
  if (authorManifest) await prepare(await included(root, "jr.yaml"));
  else {
    if (options.entries?.modules?.length) {
      const owner = await moduleResources(source, trial);
      if (owner?.doc.resources !== undefined) await prepareResources(owner, root);
    }
    if (await regularFile(join(root, "jr.yaml"))) await unlink(join(root, "jr.yaml"));
  }
  commandChecks.clear();
  await fragments.capture();
  const library = await stageModules({
    directory: base, root, stage, ...moduleSelection, options, included, packed,
    inline: externals && (async source => (await prepareModule(source)).path),
  });
  for (const id of library?.external ?? []) packages.add(id);
  if (library && inlineRoots.size) {
    for (const file of new Set(Object.values(library.inputs).flat())) recordInline(await realpath(file));
  }
  for (const id of inlineRoots.keys()) if (!inlined.has(id)) {
    throw new Error(manifest + " packages." + id + "：所选入口未将该包的模块编入制品，不能 inline");
  }
  for (const [file, moved] of inputs) await checkLoads(file, moved);
  for (const id of packages) await resolvePackage(manifest, id, tables);
  if (externals !== undefined) await unlink(stagedModules);
  if (inlined.size) removeInlinedDependencies(packed, id => inlined.has(id));
  await packDirectory(root, plan, archive, { projects, fragments });
  await mkdir(dir, { recursive: true });
  await copyFile(archive, file, constants.COPYFILE_EXCL);
  return { name, version, file, entries: deliveredEntries,
    dependencies: Object.fromEntries([...new Set([...packages, ...boundPackages, ...inlined])].map(id => [id, inlined.has(id) ? "inline" as const : "external" as const])) };
}
