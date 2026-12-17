import { lstat, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, win32 } from "node:path";
import { text } from "./config.ts";
import { address, document, projectName, release, releaseMetadata, selectedManifest, type NamedProject, type Pin } from "./install-release.ts";
import { object } from "./model.ts";

export function home() {
  return resolve(process.env.JR_HOME || join(homedir(), ".jr"));
}

export function absent(error: unknown) {
  if (!object(error) || error.code !== "ENOENT") throw error;
}

type Source = { name: string; path: string } | { name: string; url: string };

async function sources(only?: string): Promise<Source[]> {
  const file = join(home(), "sources.yaml");
  // 尚无在线官方源。两个目录均可随本机部署，用户配置替代整个默认顺序。
  const entries = await lstat(file).catch(absent) ? (await document(file)).sources : [
    { name: "local", path: "sources/local" }, { name: "official", path: "sources/official" },
  ];
  if (!Array.isArray(entries)) throw new Error(file + "：sources 需要有序数组");
  const result = new Map<string, Source>();
  for (const [i, entry] of entries.entries()) {
    const at = file + " sources[" + i + "]";
    if (!object(entry) || Object.keys(entry).length !== 2 || ("path" in entry) === ("url" in entry)) {
      throw new Error(at + "：需要 name 和 path 或 url");
    }
    const name = projectName(entry.name, at + ".name");
    if (result.has(name)) throw new Error(at + "：重复的源名 " + name);
    if ("path" in entry) {
      const path = text(entry.path, at + ".path");
      if (!isAbsolute(path) && /^[a-z][\w+.-]*:/i.test(path)) throw new Error(at + ".path：需要本地目录");
      result.set(name, { name, path: resolve(home(), path) });
    } else {
      const url = text(entry.url, at + ".url");
      if (!/^https:\/\//i.test(url)) throw new Error(at + ".url：需要 HTTPS 索引");
      result.set(name, { name, url: address(file, url) });
    }
  }
  if (!only) return [...result.values()];
  const selected = result.get(only);
  if (!selected) throw new Error(file + "：未配置源 " + only);
  return [selected];
}

// 安装和查询共用索引解析。指定项目时只解析该项，不访问旁支清单。
async function manifests(source: Source, only?: string) {
  if (only !== undefined) projectName(only, source.name + " 项目名");
  const files: { project: string; file: string }[] = [];
  if ("path" in source) {
    const names = only !== undefined ? [only] : (await readdir(source.path, { withFileTypes: true }).catch(absent) ?? [])
      .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
    for (const project of names) {
      const file = join(source.path, project, "jr.yaml");
      if (await lstat(file).catch(absent)) files.push({ project: projectName(project, file), file });
    }
    return files;
  }
  const { plugins } = await document(source.url);
  if (!object(plugins)) throw new Error(source.name + "：索引需要 plugins 对象");
  for (const project of only !== undefined ? [only] : Object.keys(plugins)) {
    if (!Object.hasOwn(plugins, project)) continue;
    const ref = text(plugins[project], source.name + " plugins." + project);
    if (ref.trim() !== ref || /^[/?#]|^[a-z][\w+.-]*:|[\\\x00-\x1f]/i.test(ref)) {
      throw new Error(source.name + "：索引需要相对发行清单路径");
    }
    files.push({ project: projectName(project, source.name + " plugins"), file: address(source.url, ref) });
  }
  return files;
}

// 本地源目录只属于当前机器。传递依赖及制品地址也不能把绝对路径带入使用方锁。
function portable(pin: Pin) {
  for (const { url } of Object.values(pin.artifacts)) {
    if (win32.isAbsolute(url)) throw new Error(pin.name + "：具名项目制品需要相对路径或 HTTPS 地址");
  }
  for (const child of Object.values(pin.plugins)) {
    if (/^https:/i.test(child.source)) continue;
    if (win32.isAbsolute(child.source)) throw new Error(child.name + "：具名项目依赖需要相对路径或 HTTPS 地址");
    portable(child);
  }
}

function fromSource(entry: Source, project: string, file: string, pin: Pin) {
  if (pin.name !== project) throw new Error(file + "：发行项目名不符 " + project);
  if ("path" in entry) {
    pin.source = project + "/jr.yaml";
    portable(pin);
  }
  pin.sourceName = entry.name;
  return pin;
}

export async function sourceProjects(name: string, only?: string) {
  const [entry] = await sources(name);
  const pins: Pin[] = [];
  for (const { project, file } of await manifests(entry, only)) {
    const { doc, file: selected, manifest } = await selectedManifest(file);
    const { pin } = releaseMetadata(doc, selected, file);
    if (manifest) pin.manifest = manifest;
    pins.push(fromSource(entry, project, file, pin));
  }
  return pins;
}

export async function namedRelease(
  { project, source, version }: NamedProject,
  cached?: (source: string, project: string, version?: string) => Promise<Pin | undefined>,
) {
  const list = await sources(source);
  for (const entry of list) {
    const saved = await cached?.(entry.name, project, version);
    if (saved) return { pin: saved };
    const [match] = await manifests(entry, project);
    if (!match) continue;
    const { file } = match;
    const pin = await release(file, file, [], version);
    if (!pin) throw new Error(file + "：需要带 artifacts 的发行描述");
    return { pin: fromSource(entry, project, file, pin) };
  }
  const checked = list.map(entry => "path" in entry ? entry.name + " (" + entry.path + ")" : entry.name);
  throw new Error(project + "：未找到发行清单，请检查源 " + checked.join("、") + " 和 sources.yaml");
}

export async function directoryManifest(name: string, project: string) {
  const [source] = await sources(name);
  if (!("path" in source)) throw new Error(name + "：需要本地目录源");
  return join(source.path, project, "jr.yaml");
}

// 只在按锁展开目录源时读取配置；HTTPS 锁已保存清单地址，不重查索引。
export async function lockedLocation(parent: string, pin: Pin) {
  if (!pin.sourceName || pin.source.startsWith("https:")) return address(parent, pin.source);
  if (pin.source !== pin.name + "/jr.yaml") throw new Error(pin.name + "：锁定的源内路径无效");
  portable(pin);
  return directoryManifest(pin.sourceName, pin.name);
}
