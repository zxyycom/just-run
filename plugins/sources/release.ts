import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import { address } from "@just-run/paths/location";
import { isDeviceName } from "@just-run/paths";
import semver from "semver";
import { asJson } from "@just-run/contracts/json";
import { entryInfo, exampleFields } from "./metadata.ts";
import { expandFields, expandManifest } from "@just-run/dsl";
import { moduleParts, checkName, text, object, readQuotas, type Json, type Quotas } from "@just-run/contracts";
import { defaultActionName, dependencies, registryName } from "./references.ts";
import { parseRequest } from "@just-run/dsl/document";

type ModuleEntry = string | { module: string; [key: string]: unknown };
type Artifact = { url: string; sha256: string };
export type Pins = Record<string, Pin>;
export type DeliveryDocumentation = { status: "mapped"; entry: string; fragment?: string } | { status: "unavailable" | "unknown" };

export interface Pin {
  source: string;
  sourceName?: string;
  // source 标识发行源；版本清单、制品及子依赖各自保留相对地址。
  manifest?: string;
  name: string;
  version: string;
  runtime?: string;
  limits?: Quotas;
  description?: string;
  example?: Json;
  examples?: Json[];
  defaultAction?: string;
  defaultService?: string;
  settings?: Record<string, Json>;
  exports: {
    actions?: Record<string, ModuleEntry>; cli?: Record<string, ModuleEntry>;
    services?: Record<string, Json>; triggers?: Record<string, Json>;
  };
  platform: string;
  artifacts: Record<string, Artifact>;
  documentation?: DeliveryDocumentation;
  plugins: Pins;
  manifestFields?: Record<string, Json>;
}

const platform = process.platform + "-" + process.arch;

// 制品和它调用的源码可能各自携带 Sources。共享上下文入口，不在进程上保存“当前版本”。
const hostKey = Symbol.for("just-run.runtime-version");
type Host = { version: string | undefined };
const shared: typeof globalThis & { [hostKey]?: AsyncLocalStorage<Host> } = globalThis;
const host = shared[hostKey] ??= new AsyncLocalStorage<Host>();

// 只接受宿主自己声明的身份，不用目录名或挂载项目补全。
export function hostVersion(name: unknown, version: unknown) {
  return name === "just-run" && exactVersion(version) ? version : undefined;
}

export function withRuntime<T>(version: string | undefined, run: () => T): T {
  if (version !== undefined && !exactVersion(version)) throw new Error("JR 宿主需要精确的发行版本");
  return host.run({ version }, run);
}

export function currentRuntime(inherited?: string) {
  // 仅无启动器的独立子进程可继承。单文件已进入宿主上下文，缺少根描述也不能借用父进程版本。
  const active = host.getStore();
  return active ? active.version : inherited;
}

// 构建记录保留未声明和显式 false 的区别；只有 true 能让交付方考虑跨平台安装。
export function readDeliveryPortable(value: unknown, file?: string) {
  if (value === undefined || typeof value === "boolean") return value;
  throw new Error((file ? file + "：" : "") + "deliveryPortable 需要布尔值");
}

// 读取整份锁时仍要拒绝坏声明，但不能在这里替所有潜在调用判断兼容性。
export function readRuntime(value: unknown, file: string) {
  if (value !== undefined && !exactVersion(value)) throw new Error(file + " runtime：需要精确的 Just Run 版本");
  return value;
}

export function checkRuntime(value: unknown, file: string, actual = currentRuntime()) {
  const required = readRuntime(value, file);
  if (required === undefined) return;
  if (actual !== required) {
    throw new Error(file + " runtime：要求 Just Run " + required + "，当前 " + (actual ?? "JR 宿主版本未知"));
  }
  return required;
}

export function exactVersion(version: unknown): version is string {
  return typeof version === "string" && /^[0-9]/.test(version) && version.trim() === version && !!semver.valid(version);
}

function fields(value: Json, field: string): Record<string, Json>;
function fields(value: unknown, field: string): Record<string, unknown>;
function fields(value: unknown, field: string) {
  if (!object(value)) throw new Error(field + " 需要对象");
  return value;
}

export async function download(source: string) {
  if (!source.startsWith("https:")) return readFile(source);
  try {
    const response = await fetch(source, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return Buffer.from(await response.arrayBuffer());
  } catch (cause) {
    throw new Error(source + "：下载失败 " + (cause instanceof Error ? cause.message : ""), { cause });
  }
}

export async function document(source: string) {
  const data = await download(source);
  try {
    return fields(parseRequest(data.toString("utf8"), "yaml"), "清单");
  } catch (cause) {
    throw new Error(source + "：" + (cause instanceof Error ? cause.message : "清单无效"), { cause });
  }
}

export function commandName(name: string) {
  if (!/^[\w-][\w.-]*$/.test(name) || isDeviceName(name) || name.endsWith(".")) throw new Error("命令名无效：" + name);
  return name;
}

// 项目内要给清单和锁预留位置。独立附件只用文件名，清单本身也可以是附件。
export function checkArtifactPaths(paths: string[], scope: "release" | "attachments" = "release") {
  const files = new Set<string>();
  for (const path of paths) {
    if (scope === "attachments" && path.includes("/")) throw new Error("附件必须位于同一目录：" + path);
    const reserved = scope === "release" && /^jr\.(yaml|lock)(\/|$)/i.test(path);
    if (reserved || path.split("/").some(part =>
      !/^[\p{L}\p{N}_.@+ -]+$/u.test(part) || part.trim() !== part || part.endsWith(".")
      || isDeviceName(part))) {
      throw new Error("制品路径无效：" + path);
    }
    const key = path.toUpperCase();
    if (files.has(key)) throw new Error("制品路径重复：" + path);
    files.add(key);
  }
  for (const path of files) {
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) {
      if (files.has(path.slice(0, i))) throw new Error("制品路径冲突：" + path);
    }
  }
}

function docsFragment(value: unknown, at: string) {
  const fragment = text(value, at);
  if (/[\x00-\x1f\x7f]/.test(fragment)) throw new Error(at + "：文档章节无效");
  return fragment;
}

// 文件名是清单目录内的相对路径，不按 URL 解码；章节只用于构造阅读链接。
export function splitDocs(value: unknown, at: string): { path: string; fragment?: string } {
  const link = text(value, at);
  const hash = link.indexOf("#");
  const path = (hash < 0 ? link : link.slice(0, hash)).replace(/^\.\//, "");
  if (/[\\:?"<>*|\x00-\x1f\x7f]|%2e|%2f|%5c/i.test(path)
    || path.split("/").some(part => !part || part.trim() !== part || part.endsWith(".") || isDeviceName(part))) {
    throw new Error(at + "：文档需要项目内相对文件路径");
  }
  return hash < 0 ? { path } : { path, fragment: docsFragment(link.slice(hash + 1), at) };
}

// 元数据只指向发行清单明确列出的制品；旧锁省略时不合成字段。
export function readDeliveryDocumentation(
  value: unknown, artifacts: string[] | ReadonlySet<string>, at: string, scope: "plugin" | "entry" = "plugin",
): DeliveryDocumentation {
  if (!object(value) || (value.status !== "mapped" && value.status !== "unavailable" && value.status !== "unknown")) {
    throw new Error(at + "：文档描述状态无效");
  }
  if (value.status !== "mapped") {
    if (Object.keys(value).some(key => key !== "status")) throw new Error(at + "：文档描述字段无效");
    return { status: value.status };
  }
  if (typeof value.entry !== "string" || Object.keys(value).some(key => key !== "status" && key !== "entry" && key !== "fragment")) {
    throw new Error(at + "：文档入口无效");
  }
  checkArtifactPaths([value.entry]);
  if (!(Array.isArray(artifacts) ? artifacts.includes(value.entry) : artifacts.has(value.entry))) {
    throw new Error(at + "：文档入口不在资源清单中：" + value.entry);
  }
  const result: DeliveryDocumentation = { status: "mapped", entry: value.entry };
  if (value.fragment !== undefined) {
    if (scope === "entry") throw new Error(at + "：入口章节请写在 docs 中");
    result.fragment = docsFragment(value.fragment, at);
  }
  return result;
}

// 插件包的 defs 保留原文。只在片段被挂载为命令时，才按它声明的源文件查询交付证据。
export function readPackageDocumentation(
  value: unknown, resources: string[] | ReadonlySet<string>, at: string, sourcePath?: string,
): DeliveryDocumentation {
  const { sources, ...plugin } = fields(value, at);
  if (sourcePath === undefined) return readDeliveryDocumentation(plugin, resources, at);
  if (sources === undefined) return { status: "unknown" };
  const paths = fields(sources, at + ".sources");
  if (!Object.hasOwn(paths, sourcePath)) return { status: "unavailable" };
  return readDeliveryDocumentation({ status: "mapped", entry: paths[sourcePath] }, resources, at + ".sources." + sourcePath);
}

// 发行时核对所有契约引用；浏览时只在点查动作后核对这一项。
export function contractFiles(key: string, spec: ModuleEntry, artifacts: Pin["artifacts"]) {
  const files = new Set<string>();
  if (typeof spec === "string") return files;
  const callbacks = spec.callbacks === undefined ? {} : fields(spec.callbacks, key + ".callbacks");
  for (const contract of [spec, ...Object.values(callbacks)]) {
    const item = fields(contract, "exports.actions." + key);
    for (const field of ["schema", "resultSchema"]) {
      const path = item[field];
      if (typeof path !== "string") continue;
      const file = path.replace(/^\.\//, "");
      if (!Object.hasOwn(artifacts, file)) throw new Error("exports.actions." + key + "." + field + " 缺少制品：" + path);
      files.add(file);
    }
  }
  return files;
}

function pinData(doc: Record<string, unknown>, source: string, plugins: Pins, chosen: string, files: unknown, mode?: "browse"): Pin {
  const name = text(doc.name, "name");
  const version = text(doc.version, "version");
  const runtime = readRuntime(doc.runtime, source);
  const limits = "limits" in doc ? readQuotas(doc.limits, source + " limits", "limits") : undefined;
  if (!exactVersion(version)) throw new Error("需要精确版本：" + version);
  const artifacts: Record<string, Artifact> = Object.create(null);
  const entries = fields(files, "artifacts." + chosen);
  const paths = Object.keys(entries);
  if (!paths.length) throw new Error("artifacts." + chosen + " 缺少制品");
  checkArtifactPaths(paths);
  for (const path of paths) {
    const entry = fields(entries[path], path);
    const url = text(entry.url, path + ".url");
    const sha256 = text(entry.sha256, path + ".sha256").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error(path + " SHA-256 摘要无效");
    artifacts[path] = { url, sha256 };
  }
  const exported = fields(doc.exports, "exports");
  const resources = new Set(paths);
  const mappings: { value: unknown; at: string }[] = [];
  function checkEntry(key: string, spec: unknown, kind: "actions" | "cli"): asserts spec is ModuleEntry {
    const at = "exports." + kind + "." + key;
    checkName(key, at);
    if (!object(spec)) {
      text(spec, at);
      return;
    }
    if ("native" in spec) throw new Error(at + "：发行入口需要模块，不能指定 native");
    // 浏览动作只核对入口路径，保留锁内原值用于核对缓存身份，不展开或复制契约。
    if (mode !== "browse" || kind === "cli") entryInfo(spec, at);
    text(spec.module, at + ".module");
    if (spec.docs !== undefined) {
      splitDocs(spec.docs, at + ".docs");
      if (spec.documentation !== undefined) mappings.push({ value: spec.documentation, at: at + ".documentation" });
    }
  }
  const cli: Record<string, ModuleEntry> = Object.create(null);
  for (const [key, spec] of Object.entries(fields(exported.cli ?? {}, "exports.cli"))) {
    checkEntry(key, spec, "cli");
    const path = (typeof spec === "string" ? spec : spec.module).replace(/^\.\//, "");
    if (!path.endsWith(".mjs") || !Object.hasOwn(artifacts, path)) throw new Error("命令制品缺失：" + path);
    resources.delete(path);
    cli[commandName(key)] = typeof spec === "string" ? path : { ...spec, module: path };
  }
  const actions: Record<string, ModuleEntry> = Object.create(null);
  for (const [key, spec] of Object.entries(fields(exported.actions ?? {}, "exports.actions"))) {
    checkEntry(key, spec, "actions");
    const ref = typeof spec === "string" ? spec : spec.module;
    const { path } = moduleParts(ref.replace(/^\.\//, ""), "exports.actions." + key);
    if (!path.endsWith(".mjs") || !Object.hasOwn(artifacts, path)) throw new Error("动作制品无效：" + ref);
    resources.delete(path);
    actions[key] = spec;
    if (mode !== "browse") contractFiles(key, spec, artifacts);
  }
  const exports: Pin["exports"] = { actions, cli };
  // 发行清单把资源和入口合在 artifacts 内；声明的模块不能冒充阅读资源。
  for (const { value, at } of mappings) readDeliveryDocumentation(value, resources, at, "entry");
  for (const kind of ["services", "triggers"] as const) {
    if (exported[kind] === undefined) continue;
    const at = "exports." + kind;
    const table = asJson(exported[kind], at);
    if (!object(table)) throw new Error(at + " 需要对象");
    for (const [key, value] of Object.entries(table)) {
      checkName(key, at + "." + key);
      fields(value, at + "." + key);
    }
    exports[kind] = table;
  }
  if (!Object.keys(actions).length && !Object.keys(cli).length && !Object.keys(exports.services ?? {}).length) {
    throw new Error("exports 缺少公开动作或命令、服务");
  }
  const description = doc.description === undefined ? undefined : text(doc.description, "description");
  const defaultAction = defaultActionName(doc.defaultAction, "defaultAction", actions);
  // 未声明新字段的旧锁必须保持序列化内容和键顺序，用于核对已安装的清单。
  const pin: Pin = {
    source, name, version, runtime, limits, description, ...exampleFields(doc, source),
    defaultAction, exports, platform: chosen, artifacts, plugins,
  };
  if (doc.documentation !== undefined) {
    pin.documentation = readDeliveryDocumentation(doc.documentation, resources, source + " documentation");
  }
  if (doc.settings !== undefined) {
    const settings = asJson(doc.settings, "settings");
    if (!object(settings)) throw new Error("settings 需要对象");
    if (typeof settings.schema === "string" && !Object.hasOwn(artifacts, settings.schema.replace(/^\.\//, ""))) {
      throw new Error("settings.schema 缺少制品");
    }
    pin.settings = settings;
  }
  if (doc.defaultService !== undefined) {
    const name = text(doc.defaultService, "defaultService");
    if (!Object.hasOwn(exports.services ?? {}, name)) throw new Error("defaultService：" + name + " 不在 exports.services 中");
    pin.defaultService = name;
  }
  return pin;
}

// 发行清单中已映射的值不能在锁的附加声明里再定义一次。只处理这三层，不进入插件数据。
function keepManifestFields(pin: Pin, doc: Record<string, Json>, refs?: Record<string, string>) {
  function mapped(data: Record<string, Json>, at: string, keys: string[]) {
    for (const key of keys) {
      if (!Object.hasOwn(data, key)) continue;
      if (!refs) throw new Error(at + "." + key + "：不能重复指定已映射的字段");
      delete data[key];
    }
  }
  const { exports, plugins, ...extra } = doc;
  if (extra.docs !== undefined) {
    const { fragment } = splitDocs(extra.docs, pin.source + " docs");
    // 旧锁保留了作者 docs，但只映射 README 文件。不能补写章节，否则会改变缓存身份。
    if (pin.documentation?.status === "mapped" && pin.documentation.fragment !== undefined && fragment !== pin.documentation.fragment) {
      throw new Error(pin.source + "：文档章节与 docs 不符");
    }
  }
  mapped(extra, "manifestFields", [
    "name", "version", "runtime", "limits", "description", "example", "examples", "defaultAction", "defaultService",
    "settings", "documentation", "artifacts", "versions", "resources", "commands", "buildRuntime", "buildWorkers",
    "deployment", "defaultCli", "devPlugins", "defs", "$ref", "$merge",
  ]);
  if (exports !== undefined) {
    const groups = { ...fields(exports, "manifestFields.exports") };
    mapped(groups, "manifestFields.exports", ["actions", "cli", "services", "triggers", "$ref", "$merge"]);
    if (Object.keys(groups).length) extra.exports = groups;
  }
  if (plugins !== undefined) {
    const bindings: Record<string, Json> = Object.create(null);
    for (const [alias, spec] of Object.entries(fields(plugins, "manifestFields.plugins"))) {
      const at = "manifestFields.plugins." + alias;
      if (refs) {
        if (!Object.hasOwn(refs, alias) || !object(spec)) continue;
      } else if (!Object.hasOwn(pin.plugins, alias)) throw new Error(at + "：没有对应的锁定依赖");
      const binding = { ...fields(spec, at) };
      mapped(binding, at, ["module", "dev", "native", "package", "optional", "source", "release", "project", "$ref", "$merge"]);
      // 空对象仍标记原声明为对象，而不是地址简写。
      bindings[alias] = binding;
    }
    if (Object.keys(bindings).length) extra.plugins = bindings;
  }
  if (Object.keys(extra).length) pin.manifestFields = extra;
}

// 缓存与离线副本仅依赖地址不同。先移除锁内身份，再还原同名用户数据。
export function installedManifest(pin: Pin, sources: Record<string, string>) {
  const { source, sourceName, manifest, artifacts, platform, plugins, manifestFields, ...definition } = pin;
  if (!manifestFields) return { ...definition, plugins: sources };
  const { exports: groups, plugins: bindings, ...data } = manifestFields;
  const exports = object(groups) ? { ...definition.exports, ...groups } : definition.exports;
  if (!object(bindings)) return { ...definition, ...data, exports, plugins: sources };
  const dependencies = Object.fromEntries(Object.entries(sources).map(([alias, module]) => {
    const spec = bindings[alias];
    return [alias, object(spec) ? { ...spec, module } : module];
  }));
  return { ...definition, ...data, exports, plugins: dependencies };
}

function readPin(raw: unknown, mode?: "browse"): Pin {
  const data = fields(raw, "锁定项目");
  const source = text(data.source, "source");
  if (data.platform !== platform && data.platform !== "default") {
    throw new Error(source + "：锁定平台与 " + platform + " 不匹配，请使用当前平台的依赖锁");
  }
  const pin = pinData(data, source, readPins(data.plugins, mode), data.platform, data.artifacts, mode);
  if (data.manifestFields !== undefined) {
    const extra = fields(asJson(data.manifestFields, "manifestFields"), "manifestFields");
    readDeliveryPortable(extra.deliveryPortable, "manifestFields");
    keepManifestFields(pin, extra);
  }
  if ("manifest" in data) pin.manifest = versionPath(data.manifest, source);
  if ("sourceName" in data) {
    pin.sourceName = registryName(data.sourceName, "sourceName");
    registryName(pin.name, "name");
  }
  return pin;
}

function readPins(raw: unknown, mode?: "browse"): Pins {
  const pins: Pins = Object.create(null);
  for (const [alias, item] of Object.entries(fields(raw, "plugins"))) {
    checkName(alias, "plugins." + alias);
    pins[alias] = readPin(item, mode);
  }
  return pins;
}

export function locked(text: string, file: string, mode?: "browse"): Pin | { plugins: Pins } {
  try {
    const root = fields(JSON.parse(text), "锁");
    return "source" in root ? readPin(root, mode) : { plugins: readPins(root.plugins, mode) };
  } catch (cause) {
    throw new Error(file + "：" + (cause instanceof Error ? cause.message : "锁无效"), { cause });
  }
}

function versionPath(value: unknown, at: string) {
  const path = text(value, at);
  if (path.trim() !== path || /[\\:?#\x00-\x1f]|^\/|(?:^|\/)\.\.(?:\/|$)|%2e|%2f|%5c/i.test(path)) {
    throw new Error(at + "：版本清单需要源内相对路径");
  }
  return path;
}

export function manifestLocation(pin: Pin) {
  return pin.manifest ? address(pin.source, pin.manifest) : pin.source;
}

export function satisfies(version: string, range: string) {
  return exactVersion(range) ? version === range : semver.satisfies(version, range);
}

// 索引和缓存共用精确匹配与范围排序；精确版本还要区分构建标识。
export function matchingVersions(versions: string[], range: string) {
  return versions.filter(version => satisfies(version, range)).sort(semver.rcompare);
}

// 只读取命中的版本。普通单版清单直接作为候选，不用顶层当前版本替代缺失版本。
export async function selectedManifest(file: string, range = "*") {
  const root = await document(file);
  if (!("versions" in root)) {
    if ("artifacts" in root && exactVersion(root.version) && !satisfies(root.version, range)) {
      throw new Error(file + "：版本 " + root.version + " 不满足 " + range);
    }
    return { doc: root, file };
  }
  const versions = fields(root.versions, file + " versions");
  const keys = Object.keys(versions);
  for (const key of keys) {
    if (!exactVersion(key)) throw new Error(file + " versions：需要精确版本 " + key);
  }
  const [version] = matchingVersions(keys, range);
  if (!version) throw new Error(file + "：没有满足 " + range + " 的版本");
  const manifest = versionPath(versions[version], file + " versions." + version);
  const selected = address(file, manifest);
  const doc = await document(selected);
  if (doc.version !== version || (root.name !== undefined && root.name !== doc.name)) {
    throw new Error(selected + "：发行项目名或版本不符 " + (root.name ?? "") + "@" + version);
  }
  return { doc, file: selected, manifest };
}

function releaseAddress(parent: string, source: string, chain: string[]) {
  const file = address(parent, source);
  if (chain.includes(file)) throw new Error("发行依赖循环：" + [...chain, file].join(" -> "));
  return file;
}

async function releaseManifest(file: string, range?: string) {
  const selected = await selectedManifest(file, range);
  const { doc, manifest } = selected;
  if (!manifest && !("artifacts" in doc) && !file.startsWith("https:")) {
    // 源码依赖的要求也可以来自清单引用；只展开这个字段，不读取无关入口。
    readRuntime(expandFields(doc, file, ["runtime"]).runtime, file);
    return undefined;
  }
  return selected;
}

export async function release(parent: string, source: string, chain: string[] = [], range?: string): Promise<Pin | undefined> {
  const file = releaseAddress(parent, source, chain);
  const selected = await releaseManifest(file, range);
  if (!selected) return;
  const pin = await resolveRelease(selected.doc, selected.file, source, selected.manifest ? [...chain, file] : chain);
  if (selected.manifest) pin.manifest = selected.manifest;
  return pin;
}

// 查询只检查当前发行清单，不沿依赖或制品地址继续下载。
export function releaseMetadata(raw: Json, file: string, source = file) {
  try {
    const doc = fields(expandManifest(raw), "清单");
    const deliveryPortable = readDeliveryPortable(doc.deliveryPortable) === true;
    const variants = fields(doc.artifacts, "artifacts");
    const chosen = Object.hasOwn(variants, platform) ? platform : "default";
    if (!Object.hasOwn(variants, chosen)) throw new Error("没有匹配平台 " + platform + " 或 default 的制品");
    const pin = pinData(doc, source, Object.create(null), chosen, variants[chosen]);
    const refs = dependencies(doc, file);
    keepManifestFields(pin, doc, refs);
    return { pin, refs, deliveryPortable };
  } catch (cause) {
    throw new Error(file + "：" + (cause instanceof Error ? cause.message : "发行描述无效"), { cause });
  }
}

// 发布前读取暂存清单，依赖仍以最终发行位置为基准。
export async function resolveRelease(doc: Json, file: string, source = file, chain: string[] = []) {
  // 根的显式选版或暂存清单不入表；发行依赖只允许地址，统一按默认范围选版。
  const resolved = new Map<string, { pin: Pin; files: Set<string> }>();
  async function visit(doc: Json, file: string, source: string, parents: string[], files: Set<string>) {
    const { pin, refs } = releaseMetadata(doc, file, source);
    const chain = [...parents, file];
    try {
      for (const [alias, ref] of Object.entries(refs)) {
        const path = releaseAddress(file, ref, chain);
        const known = resolved.get(path);
        // 索引的版本清单也在来路上。若子图会经过某个祖先，沿本路径复查并报告原始环。
        let child = known && !chain.some(parent => known.files.has(parent)) ? known : undefined;
        if (!child) {
          const selected = await releaseManifest(path);
          if (!selected) throw new Error(alias + "：运行依赖需要发行描述");
          const nested = new Set([path]);
          const next = selected.manifest ? [...chain, path] : chain;
          const dependency = await visit(selected.doc, selected.file, ref, next, nested);
          if (selected.manifest) dependency.manifest = selected.manifest;
          child = { pin: dependency, files: nested };
          resolved.set(path, child);
        }
        for (const path of child.files) files.add(path);
        // 锁仍逐别名保留相对地址原文，不把首次命中的写法带到其他位置。
        pin.plugins[alias] = { ...child.pin, source: ref };
      }
      return pin;
    } catch (cause) {
      throw new Error(file + "：" + (cause instanceof Error ? cause.message : "发行描述无效"), { cause });
    }
  }
  return visit(doc, file, source, chain, new Set());
}
