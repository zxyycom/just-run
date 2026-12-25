import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import semver from "semver";
import { asJson } from "../../packages/runtime/core/bindings.ts";
import { checkName, entryInfo, exampleFields, expandManifest, moduleParts, text } from "../project/config.ts";
import { object, type Json, type Quotas } from "../../packages/runtime/core/model.ts";
import { isDeviceName, packageName } from "../pnpm/package-name.ts";
import { parseRequest, readQuotas } from "../dsl/request.ts";

type ModuleEntry = string | { module: string; [key: string]: unknown };
type Artifact = { url: string; sha256: string };
export type Pins = Record<string, Pin>;
export type NamedProject = { project: string; source?: string; version?: string };
type PackageRef = { package: string; optional?: true };
export type ProjectRef = string | NamedProject | PackageRef;

export function isPackageRef(ref: ProjectRef): ref is PackageRef {
  return typeof ref !== "string" && "package" in ref;
}

export type DeliveryDocumentation = { status: "mapped"; entry: string } | { status: "unavailable" | "unknown" };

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
}

const platform = process.platform + "-" + process.arch;
export const runtimeVersion = "0.1.0";

// 构建记录保留未声明和显式 false 的区别；只有 true 能让交付方考虑跨平台安装。
export function readDeliveryPortable(value: unknown, file?: string) {
  if (value === undefined || typeof value === "boolean") return value;
  throw new Error((file ? file + "：" : "") + "deliveryPortable 需要布尔值");
}

export function checkRuntime(value: unknown, file: string) {
  if (value !== undefined && value !== runtimeVersion) {
    const required = typeof value === "string" ? "，要求 " + value : "";
    throw new Error(file + " runtime：需要精确的 Just Run 版本" + required + "，当前 " + runtimeVersion);
  }
  return value;
}

export function exactVersion(version: unknown): version is string {
  return typeof version === "string" && /^[0-9]/.test(version) && version.trim() === version && !!semver.valid(version);
}

export function isProjectSource(source: string) {
  return /^https?:/i.test(source) || /\.ya?ml$/i.test(source);
}

function fields<T>(value: T, field: string) {
  if (!object(value)) throw new Error(field + " 需要对象");
  return value;
}

export function address(parent: string, ref: string) {
  if (!ref.trim() || /[\0\r\n]/.test(ref)) throw new Error("来源无效");
  if (parent.startsWith("https:") || (!isAbsolute(ref) && /^[a-z][\w+.-]*:/i.test(ref))) {
    const url = URL.parse(ref, parent.startsWith("https:") ? parent : undefined);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.hash) {
      throw new Error("远程来源仅支持不含凭据和片段的 HTTPS 地址");
    }
    return url.href;
  }
  return resolve(dirname(parent), ref);
}

// 只比较解析后的地址。Windows 路径按平台规则比较，HTTPS 和缓存键保留原文。
export function sameLocation(a: string, b: string) {
  return a === b || isAbsolute(a) && isAbsolute(b) && relative(a, b) === "";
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

export function projectName(value: unknown, at: string) {
  const name = text(value, at);
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.+-]*$/u.test(name) || name.endsWith(".") || isDeviceName(name)) {
    throw new Error(at + "：名称无效，不能是路径或设备名");
  }
  return name;
}

function constraint(value: unknown, at: string) {
  const range = text(value, at);
  if (!semver.validRange(range)) throw new Error(at + "：无效的版本范围 " + range);
  return range;
}

export function projectRef(spec: unknown, at: string, local: boolean, alias?: string): ProjectRef | undefined {
  if (typeof spec === "string" && !isProjectSource(spec) && semver.validRange(spec)) {
    if (!local) throw new Error(at + "：发行依赖需要清单地址");
    return { project: projectName(alias, at), version: constraint(spec, at) };
  }
  if (object(spec)) {
    if ("dev" in spec && typeof spec.dev !== "boolean") throw new Error(at + ".dev：需要布尔值");
    if ("package" in spec) {
      if (!local) throw new Error(at + "：package 仅用于本地使用方，发行依赖需要清单地址");
      if (Object.keys(spec).some(key => key !== "package" && key !== "optional" && key !== "dev")) {
        throw new Error(at + "：package 只允许附加 optional、dev 字段，版本由包管理器选择");
      }
      const ref: PackageRef = { package: packageName(spec.package, at + ".package") };
      if ("optional" in spec) {
        if (spec.optional !== true) throw new Error(at + ".optional：只接受 true");
        ref.optional = true;
      }
      return ref;
    }
    if ("optional" in spec) throw new Error(at + ".optional：只能与 package 一起指定");
    if ("project" in spec) {
      if (!local) throw new Error(at + "：按名称引用项目仅用于本地使用方，发行依赖需要清单地址");
      if (Object.keys(spec).some(key => !["project", "source", "version", "dev"].includes(key))) {
        throw new Error(at + "：按名称引用只允许 project 和可选的 version、source、dev");
      }
      const project = projectName(spec.project, at + ".project");
      const ref: NamedProject = { project };
      if ("source" in spec) ref.source = projectName(spec.source, at + ".source");
      if ("version" in spec) ref.version = constraint(spec.version, at + ".version");
      return ref;
    }
    if ("native" in spec) {
      if ("module" in spec) throw new Error(at + "：native 与 module 不能并用");
      return;
    }
    if ("source" in spec) throw new Error(at + "：source 只能与 project 一起指定");
    spec = spec.module;
    at += ".module";
  }
  const source = text(spec, at);
  if (isProjectSource(source)) return source;
}

// 发布和发行清单只接受地址；本地消费者才可以查本机的具名源。
export function dependencies(doc: Record<string, unknown>, file: string): Record<string, string>;
export function dependencies(doc: Record<string, unknown>, file: string, local: true): Record<string, ProjectRef>;
export function dependencies(doc: Record<string, unknown>, file: string, local = false) {
  if (Object.hasOwn(doc, "devPlugins")) {
    throw new Error(file + "：不支持 devPlugins，请把绑定移到 plugins 并设置 dev: true；检查 exports 的公开范围");
  }
  const sources: Record<string, ProjectRef> = Object.create(null);
  if (doc.plugins !== undefined) {
    for (const [alias, spec] of Object.entries(fields(doc.plugins, file + " plugins"))) {
      const at = file + " plugins." + alias;
      checkName(alias, at);
      const source = projectRef(spec, at, local, alias);
      if (source) sources[alias] = source;
    }
  }
  return sources;
}

export function commandName(name: string) {
  if (!/^[\w-][\w.-]*$/.test(name) || isDeviceName(name) || name.endsWith(".")) throw new Error("命令名无效：" + name);
  return name;
}

export function defaultActionName(value: unknown, at: string, actions?: Record<string, unknown>) {
  if (value === undefined) return;
  const name = text(value, at);
  checkName(name, at);
  if (actions && !Object.hasOwn(actions, name)) throw new Error(at + "：" + name + " 不是 exports.actions 中的公开动作");
  return name;
}

// 项目内要给清单和锁预留位置。独立附件只用文件名，清单本身也可以是附件。
export function checkArtifactPaths(paths: string[], scope: "project" | "attachments" = "project") {
  const files = new Set<string>();
  for (const path of paths) {
    if (scope === "attachments" && path.includes("/")) throw new Error("附件必须位于同一目录：" + path);
    const reserved = scope === "project" && /^jr\.(yaml|lock)(\/|$)/i.test(path);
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

// 元数据只指向发行清单明确列出的制品；旧锁省略时不合成字段。
export function readDeliveryDocumentation(value: unknown, artifacts: string[], at: string): DeliveryDocumentation {
  if (!object(value) || (value.status !== "mapped" && value.status !== "unavailable" && value.status !== "unknown")) {
    throw new Error(at + "：文档描述状态无效");
  }
  if (value.status !== "mapped") {
    if (Object.keys(value).some(key => key !== "status")) throw new Error(at + "：文档描述字段无效");
    return { status: value.status };
  }
  if (typeof value.entry !== "string" || Object.keys(value).some(key => key !== "status" && key !== "entry")) {
    throw new Error(at + "：文档入口无效");
  }
  checkArtifactPaths([value.entry]);
  if (!artifacts.includes(value.entry)) throw new Error(at + "：文档入口不在资源清单中：" + value.entry);
  return { status: "mapped", entry: value.entry };
}

function pinData(doc: Record<string, unknown>, source: string, plugins: Pins, chosen: string, files: unknown): Pin {
  const name = text(doc.name, "name");
  const version = text(doc.version, "version");
  const runtime = checkRuntime(doc.runtime, source);
  const limits = "limits" in doc ? readQuotas(doc.limits, source + " limits", "limits") : undefined;
  if (!exactVersion(version)) throw new Error("需要精确版本：" + version);
  const artifacts: Record<string, Artifact> = Object.create(null);
  const entries = fields(files, "artifacts." + chosen);
  if (!Object.keys(entries).length) throw new Error("artifacts." + chosen + " 缺少制品");
  checkArtifactPaths(Object.keys(entries));
  for (const [path, spec] of Object.entries(entries)) {
    const entry = fields(spec, path);
    const url = text(entry.url, path + ".url");
    const sha256 = text(entry.sha256, path + ".sha256").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error(path + " SHA-256 摘要无效");
    artifacts[path] = { url, sha256 };
  }
  const exported = fields(doc.exports, "exports");
  function entry(key: string, spec: unknown, kind: "actions" | "cli"): ModuleEntry {
    const at = "exports." + kind + "." + key;
    checkName(key, at);
    if (!object(spec)) return text(spec, at);
    if ("native" in spec) throw new Error(at + "：发行入口需要模块，不能指定 native");
    entryInfo(spec, doc, at);
    return { ...spec, module: text(spec.module, at + ".module") };
  }
  const cli: Record<string, ModuleEntry> = Object.create(null);
  for (const [key, value] of Object.entries(fields(exported.cli ?? {}, "exports.cli"))) {
    const spec = entry(key, value, "cli");
    const path = (typeof spec === "string" ? spec : spec.module).replace(/^\.\//, "");
    if (!path.endsWith(".mjs") || !Object.hasOwn(artifacts, path)) throw new Error("命令制品缺失：" + path);
    cli[commandName(key)] = typeof spec === "string" ? path : { ...spec, module: path };
  }
  const actions: Record<string, ModuleEntry> = Object.create(null);
  for (const [key, value] of Object.entries(fields(exported.actions ?? {}, "exports.actions"))) {
    const spec = entry(key, value, "actions");
    const ref = typeof spec === "string" ? spec : spec.module;
    const { path } = moduleParts(ref.replace(/^\.\//, ""), "exports.actions." + key);
    if (!path.endsWith(".mjs") || !Object.hasOwn(artifacts, path)) throw new Error("动作制品无效：" + ref);
    actions[key] = spec;
    if (typeof spec === "string") continue;
    const callbacks = spec.callbacks === undefined ? {} : fields(spec.callbacks, key + ".callbacks");
    for (const contract of [spec, ...Object.values(callbacks)]) {
      const item = fields(contract, "exports.actions." + key);
      for (const field of ["schema", "resultSchema"]) {
        const path = item[field];
        if (typeof path === "string" && !Object.hasOwn(artifacts, path.replace(/^\.\//, ""))) {
          throw new Error("exports.actions." + key + "." + field + " 缺少制品：" + path);
        }
      }
    }
  }
  const exports: Pin["exports"] = { actions, cli };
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
    pin.documentation = readDeliveryDocumentation(doc.documentation, Object.keys(artifacts), source + " documentation");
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

function readPin(raw: unknown): Pin {
  const data = fields(raw, "锁定项目");
  const source = text(data.source, "source");
  if (data.platform !== platform && data.platform !== "default") {
    throw new Error(source + "：锁定平台与 " + platform + " 不匹配，请使用当前平台的依赖锁");
  }
  const pin = pinData(data, source, readPins(data.plugins), data.platform, data.artifacts);
  if ("manifest" in data) pin.manifest = versionPath(data.manifest, source);
  if ("sourceName" in data) {
    pin.sourceName = projectName(data.sourceName, "sourceName");
    projectName(pin.name, "name");
  }
  return pin;
}

function readPins(raw: unknown): Pins {
  const pins: Pins = Object.create(null);
  for (const [alias, item] of Object.entries(fields(raw, "plugins"))) {
    checkName(alias, "plugins." + alias);
    pins[alias] = readPin(item);
  }
  return pins;
}

export function locked(text: string, file: string): Pin | { plugins: Pins } {
  try {
    const root = fields(JSON.parse(text), "锁");
    return "source" in root ? readPin(root) : { plugins: readPins(root.plugins) };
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
    checkRuntime(doc.runtime, file);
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
    return { pin, refs: dependencies(doc, file), deliveryPortable };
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
