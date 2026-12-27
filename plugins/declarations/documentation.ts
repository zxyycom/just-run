import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { verifyArtifact } from "@just-run/sources/artifact-store";
import { cachedManifestPin } from "@just-run/sources/cache";
import {
  readDeliveryDocumentation, readPackageDocumentation, splitDocs, type DeliveryDocumentation, type Pin,
} from "@just-run/sources/release";
import { readDocument } from "@just-run/dsl/document";
import { expandFields } from "@just-run/dsl";
import { isStringArray, object, type Json } from "@just-run/contracts/values";

export type Documentation = { status: "available"; entry: string; link?: string } | { status: "unavailable" | "unknown" };

type Links = { docs?: unknown; documentation?: unknown };
type Identity = { name?: unknown; version?: unknown };
export type ManifestInput = { file: string; raw: Json };

// 动作可以有自己的版本。先核对插件身份，不能拿动作版本代替清单版本。
function checkIdentity(file: string, pin: Pin, { name, version }: Identity) {
  if (name !== pin.name || version !== pin.version) {
    throw new Error(file + "：项目名称或版本与发行锁不一致，预期 " + pin.name + "@" + pin.version);
  }
}

async function readable(root: string, file: string) {
  try {
    const path = relative(await realpath(root), await realpath(file));
    if (isAbsolute(path) || path === ".." || path.startsWith(".." + sep)) throw new Error(file + "：文档链接超出目录 " + root);
    if (!(await stat(file)).isFile()) return false;
    await access(file, constants.R_OK);
    return true;
  } catch (error) {
    if (object(error) && (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "EACCES")) return false;
    throw error;
  }
}

async function locate(root: string, mapping?: DeliveryDocumentation, pin?: Pin): Promise<Documentation> {
  if (!mapping) return { status: "unknown" };
  if (mapping.status !== "mapped") return mapping;
  const { entry: path, fragment } = mapping;
  const entry = join(root, path);
  if (pin) {
    const artifact = pin.artifacts[path];
    if (!artifact) throw new Error(entry + "：文档入口不在发行锁中");
    await verifyArtifact(entry, artifact.sha256, root);
  } else if (!await readable(root, entry)) return { status: "unavailable" };
  return { status: "available", entry, ...(fragment === undefined ? {} : { link: entry + "#" + fragment }) };
}

// 旧锁和旧包可能只在作者声明中保留章节。仅补全查询结果，不改变映射或锁的序列化内容。
function pluginPage(root: string, mapping: DeliveryDocumentation | undefined, docs: unknown, pin?: Pin) {
  if (docs === undefined) return locate(root, mapping, pin);
  const { fragment } = splitDocs(docs, root + " docs");
  if (mapping?.status !== "mapped") return locate(root, mapping, pin);
  if (mapping.fragment !== undefined && mapping.fragment !== fragment) throw new Error(root + "：文档章节与 docs 不符");
  return locate(root, { ...mapping, fragment }, pin);
}

export function installedDocumentation(root: string, pin: Pin) {
  return pluginPage(root, pin.documentation, pin.manifestFields?.docs, pin);
}

function checkLock(file: string, declared: Links, locked: Links) {
  if (declared.docs !== locked.docs || JSON.stringify(declared.documentation) !== JSON.stringify(locked.documentation)) {
    throw new Error(file + "：文档描述与发行锁不一致");
  }
}

// 直接按缓存清单点查时，没有经过依赖选版提供的脚本核验。先确认脚本，再信任尾标中的子命令映射。
export async function verifyCachedCommand(item: Links & {
  manifest: string; entry: string; name: string; provider: string; version: string;
}) {
  const pin = await cachedManifestPin(item.manifest);
  if (!pin) return;
  checkIdentity(item.manifest, pin, { name: item.provider, version: item.version });
  const root = dirname(item.manifest);
  const spec = pin.exports.cli?.[item.name];
  const module = typeof spec === "string" ? spec : spec?.module;
  if (!module || join(root, module) !== item.entry) throw new Error(item.manifest + "：命令与发行锁不一致");
  checkLock(item.manifest, item, object(spec) ? { docs: spec.docs, documentation: spec.documentation } : {});
  await verifyArtifact(item.entry, pin.artifacts[module].sha256, root);
  return pin;
}

export async function sourceDocumentation({ file, doc }: { file: string; doc: Identity & Links & { resources?: unknown } }) {
  const root = dirname(file);
  const pin = await cachedManifestPin(file);
  if (pin) {
    checkIdentity(file, pin, doc);
    const documentation = doc.documentation === undefined ? undefined
      : readDeliveryDocumentation(doc.documentation, Object.keys(pin.artifacts), file + " documentation");
    checkLock(file, { docs: doc.docs, documentation }, { docs: pin.manifestFields?.docs, documentation: pin.documentation });
    return installedDocumentation(root, pin);
  }
  if (doc.documentation === undefined) {
    const { path, fragment } = doc.docs === undefined ? { path: "README.md" } : splitDocs(doc.docs, file + " docs");
    return locate(root, { status: "mapped", entry: path, fragment });
  }
  if (!isStringArray(doc.resources)) throw new Error(file + "：文档映射需要资源清单");
  const mapping = readPackageDocumentation(doc.documentation, doc.resources, file + " documentation");
  return pluginPage(root, mapping, doc.docs);
}

// 嵌入信息只提供相对位置；旧制品没有元数据时不能从资源列表猜测。
export async function artifactDocumentation(root: string, value: unknown, resources: string[], pin?: Pin) {
  const mapping = value === undefined ? undefined : readDeliveryDocumentation(value, resources, "制品文档描述");
  if (pin) checkLock(root, { documentation: mapping }, { documentation: pin.documentation });
  return locate(root, mapping, pin);
}

type Source = { file: string; kind: "cli" | "action"; name: string; version: string; manifest?: ManifestInput };
type Delivery = { root: string; resources: string[]; pin?: Pin };

function entryMapping(spec: Links, delivery: Delivery, fragment?: string) {
  const { root, resources, pin } = delivery;
  if (spec.documentation === undefined) return locate(root);
  const mapping = readDeliveryDocumentation(spec.documentation, resources, root + " documentation", "entry");
  if (mapping.status !== "mapped") return locate(root, mapping);
  return locate(root, { ...mapping, fragment }, pin);
}

// 入口不继承插件的阅读位置。只对点查的声明核对映射、文件和摘要，不探测其他节点。
export async function entryDocumentation(spec: Links, location?: Source | Delivery): Promise<{ docs?: Documentation }> {
  if (!location) return spec.docs === undefined ? {} : { docs: { status: "unknown" } };
  if ("root" in location) {
    if (spec.docs === undefined) return {};
    const { fragment } = splitDocs(spec.docs, location.root + " docs");
    return { docs: await entryMapping(spec, location, fragment) };
  }

  const { file, kind, name, manifest } = location;
  const root = dirname(file);
  const pin = await cachedManifestPin(file);
  if (!pin && spec.docs === undefined) return {};
  // 挂载节点可能来自另一份清单；只复用同一声明方的原文。
  const raw = manifest?.file === file ? manifest.raw : await readDocument(file);
  if (pin) {
    checkIdentity(file, pin, expandFields(raw, file, ["name", "version"]));
    const entry = pin.exports[kind === "action" ? "actions" : "cli"]?.[name];
    const version = kind === "action" && object(entry) && entry.version !== undefined ? entry.version : pin.version;
    if (entry === undefined || location.version !== version) {
      throw new Error(file + "：" + name + " 入口或版本与发行锁不一致");
    }
    checkLock(file, spec, object(entry) ? { docs: entry.docs, documentation: entry.documentation } : {});
  }
  if (spec.docs === undefined) return {};
  const { path, fragment } = splitDocs(spec.docs, file + " " + kind + "." + name + ".docs");
  if (pin) return { docs: await entryMapping(spec, { root, resources: Object.keys(pin.artifacts), pin }, fragment) };

  const doc = expandFields(raw, file, ["documentation", "resources"]);
  if (spec.documentation === undefined && doc.documentation === undefined) {
    return { docs: await locate(root, { status: "mapped", entry: path, fragment }) };
  }
  if (!isStringArray(doc.resources)) throw new Error(file + "：文档映射需要资源清单");
  // 包里的 defs 保留原文，挂载为命令后才按源文件查实际交付位置。
  if (spec.documentation === undefined) {
    const mapping = readPackageDocumentation(doc.documentation, doc.resources, file + " documentation", path);
    return { docs: mapping.status === "mapped" ? await locate(root, { ...mapping, fragment }) : mapping };
  }
  return { docs: await entryMapping(spec, { root, resources: doc.resources }, fragment) };
}

// 审阅多个项目时只定位文档，不展开每份清单的公开命令树。
export async function documentation(input: unknown) {
  if (!object(input) || !isStringArray(input.files) || !input.files.every(isAbsolute)
    || Object.keys(input).some(key => key !== "files")) {
    throw new Error("documentation 需要 files（项目清单绝对路径数组）");
  }
  async function lookup(file: string) {
    const doc = expandFields(await readDocument(file), file, ["name", "version", "docs", "documentation", "resources"]);
    return sourceDocumentation({ file, doc });
  }
  // 多个候选可以指向同一版清单。本次只核对一次，仍按输入顺序分别返回结果。
  const pending = new Map<string, Promise<Documentation>>();
  return Promise.all(input.files.map(async file => {
    const previous = pending.get(file);
    if (previous) return { ...await previous };
    const result = lookup(file);
    pending.set(file, result);
    return result;
  }));
}
