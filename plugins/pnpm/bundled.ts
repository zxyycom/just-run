import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtempDisposable, readFile, realpath, rmdir, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { isMap, parse, parseDocument } from "yaml";
import { intersects, satisfies, valid, validRange } from "semver";
import { checkDirectory, regularFile } from "../install/artifact-store.ts";
import { readDescription } from "../declarations/artifact.ts";
import { absent } from "../install/sources.ts";
import { readText, replace } from "../install/state.ts";
import { object } from "../../packages/runtime/core/model.ts";
import { packageName } from "./package-name.ts";
import type { pnpmProject } from "./state.ts";

type Bundle = { name: string; version: string; directory: string };
type Project = Awaited<ReturnType<typeof pnpmProject>>;
type Importer = { name: string; version?: string };
type PnpmSources = {
  pack(directory: string, output: string): Promise<void>;
  workspaceLinking(): Promise<string>;
  listWorkspace(name: string): Promise<string>;
};

const bundleDirectory = ".jr-bundled";
const catalogPath = "packages/bundled.json";

export function bundledPath(digest: string) {
  return bundleDirectory + "/" + digest + ".tgz";
}

export function bundledDigest(path: string) {
  return path.startsWith(bundleDirectory + "/") ? /^([a-f0-9]{64})\.tgz$/.exec(path.slice(bundleDirectory.length + 1))?.[1] : undefined;
}

// 随版来源由启动制品的描述声明，不取决于此模块在打包前位于哪里。
async function bundledRoot() {
  const entry = process.argv[1];
  const file = entry && await realpath(entry).catch(absent);
  if (!file) return;
  // 源码入口、独立工具和其他 Node 宿主可能没有 global-jr 描述。
  const description = await readDescription(file, "global-jr", []).catch(() => undefined);
  if (description?.project === "just-run" && description.resources.includes(catalogPath)) return dirname(file);
}

async function catalog(root: string): Promise<Bundle[]> {
  const file = join(root, catalogPath);
  const base = dirname(file);
  const text = await readText(file);
  if (text === undefined) return [];
  let entries: unknown;
  try { entries = JSON.parse(text); } catch { throw new Error(file + "：需要包目录数组"); }
  if (!Array.isArray(entries) || entries.some(entry => typeof entry !== "string" || !/^[\w.-]+$/.test(entry)
    || entry === "." || entry === "..")) throw new Error(file + "：需要不含路径的包目录数组");
  const result: Bundle[] = [];
  for (const entry of entries) {
    const directory = join(base, entry);
    await checkDirectory(directory, base);
    const manifest = join(directory, "package.json");
    let data: unknown;
    try { data = JSON.parse(await readFile(manifest, "utf8")); } catch { throw new Error(manifest + "：需要有效的包清单"); }
    const name = packageName(object(data) ? data.name : undefined, manifest + " name");
    const version = object(data) && typeof data.version === "string" ? valid(data.version) : null;
    if (!object(data) || !version || version !== data.version || result.some(item => item.name === name)) {
      throw new Error(manifest + "：需要唯一包名和精确版本");
    }
    result.push({ name, version, directory });
  }
  return result;
}

function dependencies(manifest: Record<string, unknown>, direct: boolean) {
  const { devDependencies, dependencies, optionalDependencies } = manifest;
  return {
    ...(direct && object(devDependencies) ? devDependencies : {}),
    ...(object(dependencies) ? dependencies : {}),
    ...(object(optionalDependencies) ? optionalDependencies : {}),
  };
}

export async function readPackedManifest(path: string): Promise<unknown> {
  const windows = process.platform === "win32";
  const tar = windows ? join(process.env.SystemRoot ?? "", "System32", "tar.exe") : "/usr/bin/tar";
  if (!isAbsolute(tar)) throw new Error("无法定位系统 tar");
  try {
    const { stdout } = await promisify(execFile)(tar, ["-xOzf", path, "package/package.json"], {
      timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
      env: windows ? { SystemRoot: process.env.SystemRoot } : { PATH: "/usr/bin:/bin" },
    });
    return JSON.parse(stdout);
  } catch {
    throw new Error(path + "：无法读取 package/package.json，请检查压缩包与系统 tar");
  }
}

async function localPackage(path: string): Promise<{ manifest: unknown; directory: boolean } | undefined> {
  try {
    // 与 pnpm 和 add 的本地来源一致：读链接指向的目录或压缩包。
    const info = await stat(path);
    if (info.isDirectory()) {
      const manifest = await readText(join(path, "package.json"));
      if (manifest !== undefined) return { manifest: JSON.parse(manifest), directory: true };
    }
    if (info.isFile() && /\.(?:tgz|tar\.gz)$/i.test(path)) return { manifest: await readPackedManifest(path), directory: false };
  } catch {
    // 可选来源可能缺失，探测也可能不认识 pnpm 支持的制品。实际安装由 pnpm 判断。
  }
}

function localSource(spec: string, directory: string) {
  const installDirectory = spec.startsWith("file:");
  const value = installDirectory ? spec.slice(5) : spec;
  if (!value || !isAbsolute(value) && /^[a-z][\w+.-]*:/i.test(value)) return;
  if (installDirectory || isAbsolute(value) || value.startsWith("./") || value.startsWith("../")
    || /\.(?:tgz|tar\.gz)$/i.test(value)) return { path: resolve(directory, value), installDirectory };
}

function matchesSelector(selector: string, name: string, match: (range: string) => boolean) {
  if (selector === name) return true;
  if (!selector.startsWith(name + "@")) return false;
  const range = selector.slice(name.length + 1);
  return !range || match(range);
}

function hasOverride(keys: string[], bundle: Bundle, importer: Importer) {
  return keys.some(key => {
    // 父包匹配实际版本，依赖匹配声明范围；两者跟随 pnpm 的覆盖规则。
    const separator = key.search(/[^ |@]>/) + 1;
    return (!separator || matchesSelector(key.slice(0, separator), importer.name,
      range => importer.version !== undefined && satisfies(importer.version, range)))
      && matchesSelector(key.slice(separator ? separator + 1 : 0), bundle.name,
        range => !!validRange(range) && intersects(bundle.version, range));
  });
}

function hasImporterResolution(importer: unknown, bundle: Bundle) {
  if (!object(importer)) return false;
  return [importer.dependencies, importer.devDependencies, importer.optionalDependencies].some(group => {
    const entry = object(group) ? group[bundle.name] : undefined;
    return object(entry) && entry.specifier === bundle.version && typeof entry.version === "string";
  });
}

// 仅为本次安装涉及的精确版本增加来源。锁定制品和适用的用户覆盖优先。
export async function prepareBundled(
  project: Project, operation: "install" | "add" | "update" | "remove", target: string | undefined,
  frozen: boolean, root: string | undefined, pnpm: PnpmSources,
) {
  if (frozen || operation !== "install" && operation !== "add") return;
  root ??= await bundledRoot();
  if (!root) return;
  const source = target && localSource(target, project.directory);
  const targetVersion = target?.indexOf("@", 1) ?? -1;
  const bundles = await catalog(root);
  if (!bundles.length) return;
  const workspaceFile = join(project.root, "pnpm-workspace.yaml");
  const raw = await readText(workspaceFile);
  const config: unknown = raw === undefined ? {} : parse(raw, { merge: true });
  const overrides = object(config) && object(config.overrides) ? Object.keys(config.overrides) : [];
  const lockText = await readText(join(project.root, "pnpm-lock.yaml"));
  const lock: unknown = lockText === undefined ? {} : parse(lockText);
  const locked = object(lock) && object(lock.packages) ? Object.keys(lock.packages) : [];
  const member = relative(project.root, project.directory).split(sep).join("/") || ".";
  const importerLock = object(lock) && object(lock.importers) ? lock.importers[member] : undefined;
  const candidates = bundles.filter(bundle => !locked.some(key => key === bundle.name + "@" + bundle.version
    || key.startsWith(bundle.name + "@" + bundle.version + "(")));
  if (!candidates.length) return;
  const selected = new Map<Bundle, Set<string>>();
  const workspaceSources = new Map<Bundle, boolean>();
  let workspaceLinking: string | undefined;
  async function hasWorkspaceSource(bundle: Bundle, direct: boolean) {
    if (!project.workspace) return false;
    workspaceLinking ??= await pnpm.workspaceLinking();
    if (workspaceLinking !== "deep" && (!direct || workspaceLinking !== "true")) return false;
    const previous = workspaceSources.get(bundle);
    if (previous !== undefined) return previous;
    const output = await pnpm.listWorkspace(bundle.name);
    let members: unknown;
    try { members = JSON.parse(output || "[]"); } catch {
      throw new Error(workspaceFile + "：pnpm list 未返回有效 JSON，无法确认随版包的工作区来源");
    }
    if (!Array.isArray(members)) throw new Error(workspaceFile + "：pnpm list 未返回工作区成员数组");
    const present = members.some(item => object(item) && item.name === bundle.name && item.version === bundle.version
      && typeof item.path === "string" && isAbsolute(item.path) && !!relative(project.directory, item.path));
    workspaceSources.set(bundle, present);
    return present;
  }
  async function inspect(data: unknown, direct: boolean, { only, except }: { only?: string; except?: string } = {}) {
    if (!object(data)) return {};
    const deps = dependencies(data, direct);
    const importer: Importer | undefined = typeof data.name === "string" && /^(?:@[\w.~-]+\/)?[\w.~-]+$/.test(data.name)
      ? { name: data.name, version: typeof data.version === "string" ? valid(data.version) ?? undefined : undefined }
      : undefined;
    // 无法定位父包时不写全局覆盖，仍让 pnpm 处理项目自己的来源。
    if (!importer) return deps;
    for (const bundle of candidates) {
      if ((only !== undefined && bundle.name !== only) || bundle.name === except || deps[bundle.name] !== bundle.version
        || (direct && hasImporterResolution(importerLock, bundle)) || hasOverride(overrides, bundle, importer)
        || await hasWorkspaceSource(bundle, direct)) continue;
      // pnpm 按相交范围匹配版本选择器；不限定父包会改写其他依赖的兼容范围。
      const selector = importer.name + (importer.version ? "@" + importer.version : "") + ">" + bundle.name + "@" + bundle.version;
      let selectors = selected.get(bundle);
      if (!selectors) selected.set(bundle, selectors = new Set());
      selectors.add(selector);
    }
    return deps;
  }
  async function inspectProject(selection: { only?: string; except?: string }): Promise<Record<string, unknown>> {
    const manifest = await readText(join(project.directory, "package.json"));
    return manifest === undefined ? {} : inspect(JSON.parse(manifest), true, selection);
  }
  if (operation === "add") {
    // add 也解析项目尚未安装的直接依赖，但本次显式接入的目标取代旧声明。
    const incoming = source ? await localPackage(source.path) : undefined;
    const pkg = incoming?.manifest;
    const replacing = source ? (object(pkg) && typeof pkg.name === "string" ? pkg.name : undefined)
      : target?.slice(0, targetVersion < 0 ? undefined : targetVersion);
    await inspectProject({ except: replacing });
    // 普通目录参数建立链接；其依赖由原目录负责。
    if (source && incoming && (!incoming.directory || source.installDirectory)) await inspect(pkg, false);
  } else if (source) {
    const local = await localPackage(source.path);
    if (local && (!local.directory || source.installDirectory)) await inspect(local.manifest, false);
  } else {
    // 指定版本的定向 install 不会按旧的 file: 声明安装。
    if (targetVersion >= 0) return;
    const deps = await inspectProject({ only: target });
    const paths = new Map<string, boolean>();
    for (const spec of target ? [deps[target]] : Object.values(deps)) {
      const local = typeof spec === "string" ? localSource(spec, project.directory) : undefined;
      if (local) paths.set(local.path, local.installDirectory || paths.get(local.path) === true);
    }
    for (const [path, installDirectory] of paths) {
      const local = await localPackage(path);
      if (local && (!local.directory || installDirectory)) await inspect(local.manifest, false);
    }
  }
  if (!selected.size) return;
  const doc = parseDocument(raw ?? "{}");
  if (doc.errors.length || !isMap(doc.contents)) throw new Error(workspaceFile + "：需要可编辑的工作区配置对象");
  if (!doc.has("overrides")) doc.set("overrides", doc.createNode({}));
  if (!isMap(doc.get("overrides", true))) throw new Error(workspaceFile + "：需要可编辑的 overrides 映射");
  const created: string[] = [];
  const dest = join(project.root, bundleDirectory);
  let createdDirectory = false;
  async function rollback() {
    // 若外层没有恢复配置，保留仍可能被它引用的制品。
    const current = created.length ? await readText(workspaceFile) : undefined;
    for (const digest of created) {
      const path = bundledPath(digest);
      if (current?.includes(digest + ".tgz")) continue;
      const file = join(project.root, path);
      if ((await lstat(file).catch(absent))?.isFile() && hash("sha256", await readFile(file)) === digest) await unlink(file);
    }
    if (createdDirectory) await rmdir(dest).catch(error => {
      if (!object(error) || !["ENOENT", "ENOTEMPTY", "EEXIST"].includes(String(error.code))) throw error;
    });
  }
  try {
    await using stage = await mkdtempDisposable(join(tmpdir(), "jr-bundled-"));
    await checkDirectory(dest, project.root);
    if (!await lstat(dest).catch(absent)) { await mkdir(dest); createdDirectory = true; }
    for (const [bundle, selectors] of selected) {
      const temporary = join(stage.path, bundle.name.replace("/", "+") + ".tgz");
      await pnpm.pack(bundle.directory, temporary);
      const digest = hash("sha256", await readFile(temporary));
      const path = bundledPath(digest);
      const file = join(project.root, path);
      try {
        await copyFile(temporary, file, constants.COPYFILE_EXCL);
        created.push(digest);
      } catch (error) {
        if (!object(error) || error.code !== "EEXIST" || !await regularFile(file)
          || hash("sha256", await readFile(file)) !== digest) throw error;
      }
      for (const selector of selectors) doc.setIn(["overrides", selector], "file:./" + path);
    }
    await replace(workspaceFile, doc.toString({ lineWidth: 0 }).replaceAll("\n", raw?.includes("\r\n") ? "\r\n" : "\n"));
    return rollback;
  } catch (error) {
    try { await rollback(); } catch (cause) {
      throw new AggregateError([error, cause], dest + "：无法清理本次生成的随版包", { cause: error });
    }
    throw error;
  }
}
