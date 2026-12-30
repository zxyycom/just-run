import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { object } from "@just-run/contracts/values";
import { checkPackageName } from "@just-run/paths";
import { readText } from "@just-run/paths/text";
import { satisfies, valid, validRange } from "semver";
import { isScalar, parseDocument, visit } from "yaml";
import { memberKey, packageLocation, packageManifest } from "./workspace.ts";

type Declaration = { manifest: string; group: string; specifier: string };
export type Requirement =
  | { kind: "absent"; manifest: string }
  | ({ kind: "unlocked" } & Declaration)
  | ({ kind: "locked"; lock: string; version: string; integrity: string; source?: string } & Declaration);

const groups = ["dependencies", "devDependencies"];

function declaration(data: Record<string, unknown>, manifest: string, name: string) {
  let found: Declaration | undefined;
  for (const group of groups) {
    const deps = data[group];
    if (deps === undefined) continue;
    if (!object(deps)) throw new Error(manifest + "：" + group + " 需要依赖对象");
    if (!Object.hasOwn(deps, name)) continue;
    if (found) throw new Error(manifest + "：" + name + " 在多个依赖组重复声明");
    const specifier = deps[name];
    if (typeof specifier !== "string" || specifier.split("||").some(part => !part.trim())) {
      throw new Error(manifest + "：" + group + "." + name + " 需要非空的依赖规格");
    }
    found = { manifest, group, specifier };
  }
  if (found && object(data.optionalDependencies) && Object.hasOwn(data.optionalDependencies, name)) {
    throw new Error(manifest + "：" + name + " 在 optionalDependencies 重复声明");
  }
  return found;
}

// 宽映射逐对比较键会让共享锁的检查量随包数平方增长。转换前按映射单独查重。
function parseMapping(file: string, text: string, schema: "json" | "core") {
  const invalid = new Error(file + "：请检查文件格式、重复键和合并冲突");
  try {
    const doc = parseDocument(text, { schema, prettyErrors: false, resolveKnownTags: false, uniqueKeys: false });
    if (doc.errors.length || doc.warnings.length || doc.directives.yaml.version !== "1.2") throw invalid;
    visit(doc, {
      Map(_, node) {
        const keys = new Set<string>();
        for (const { key } of node.items) {
          if (!isScalar(key) || typeof key.value !== "string" || keys.has(key.value)) throw invalid;
          keys.add(key.value);
        }
      },
    });
    return doc;
  } catch {
    throw invalid;
  }
}

async function readLock(lock: string) {
  const text = await readText(lock);
  if (text === undefined) return;
  let data: unknown;
  try {
    data = parseMapping(lock, text, "core").toJS({ maxAliasCount: 0 });
  } catch {
    // 不把含私有来源的 YAML 原文带进启动诊断。
  }
  if (!object(data)) throw new Error(lock + "：请检查 pnpm 锁文件 YAML、重复键和合并冲突");
  if (data.lockfileVersion !== "9.0") throw new Error(lock + "：仅支持 lockfileVersion '9.0'");
  return data;
}

function fileSource(base: string, spec: string, at: string) {
  const path = spec.slice(5);
  if (!spec.startsWith("file:") || !/\.(tgz|tar\.gz)$/.test(path) || /^(?:~|\/\/)|[\0\r\n]/.test(path)) {
    throw new Error(at + "：file: 仅支持本地 .tgz 或 .tar.gz 压缩包");
  }
  return "file:" + resolve(base, path);
}

function exact(version: unknown): version is string {
  return typeof version === "string" && /^[0-9]/.test(version) && version.trim() === version && !!valid(version);
}

function directDependency(data: Record<string, unknown>, lock: string, member: string, name: string,
  { group, specifier }: Declaration) {
  const at = lock + " importers[" + member + "]." + group + "." + name;
  const importer = object(data.importers) && Object.hasOwn(data.importers, member) ? data.importers[member] : undefined;
  if (!object(importer)) throw new Error(at + "：缺少当前工作区成员");
  for (const key of [...groups, "optionalDependencies"]) {
    const table = importer[key];
    if (table === undefined) continue;
    if (!object(table)) throw new Error(at + "：" + key + " 需要依赖对象");
    if (key !== group && Object.hasOwn(table, name)) throw new Error(at + "：依赖组与声明冲突，请核对 " + key);
  }
  const deps = importer[group];
  const item = object(deps) && Object.hasOwn(deps, name) ? deps[name] : undefined;
  if (!object(item)) throw new Error(at + "：缺少本组直接依赖");
  if (item.specifier !== specifier) throw new Error(at + "：specifier 与声明不一致，请同步锁文件");
  const ref = item.version;
  const local = specifier.startsWith("file:");
  if (typeof ref !== "string" || (local ? !ref.startsWith("file:")
    : !exact(ref) || !satisfies(ref, specifier) || (exact(specifier) && specifier !== ref))) {
    throw new Error(at + "：version 解析不受支持或不满足声明");
  }
  return { at, ref, local };
}

function resolution(data: Record<string, unknown>, lock: string, root: string, directory: string,
  name: string, declared: Declaration) {
  const { at, ref, local } = directDependency(data, lock, memberKey(root, directory), name, declared);
  const key = name + "@" + ref;
  const pkg = object(data.packages) ? data.packages[key] : undefined;
  if (!object(pkg) || !object(pkg.resolution)) throw new Error(at + "：缺少 packages 包条目或 resolution");
  if (!object(data.snapshots) || !object(data.snapshots[key])) throw new Error(at + "：缺少 snapshots 解析条目");
  const { integrity, tarball } = pkg.resolution;
  if (Object.keys(pkg.resolution).some(field => field !== "integrity" && field !== "tarball")) {
    throw new Error(at + "：不支持目录、链接或未知的 resolution");
  }
  if (typeof integrity !== "string" || !/^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/.test(integrity)) {
    throw new Error(at + "：需要原包的 SHA-512 integrity");
  }
  const version = local ? pkg.version : ref;
  if (!exact(version) || (pkg.version !== undefined && pkg.version !== version)
    || (pkg.name !== undefined && pkg.name !== name)) {
    throw new Error(at + "：packages 包名或精确版本不符");
  }
  if (local) {
    const source = fileSource(directory, declared.specifier, at);
    if (typeof tarball !== "string" || fileSource(root, ref, at) !== source || fileSource(root, tarball, at) !== source) {
      throw new Error(at + "：file: 解析或 tarball 与成员声明指向不同压缩包");
    }
    return { version, integrity, source };
  }
  if (tarball === undefined) return { version, integrity };
  if (typeof tarball !== "string" || !/^https:\/\/[^/@?#\s\\]+\/[^?#\s\\]+$/.test(tarball) || !URL.canParse(tarball)) {
    throw new Error(at + "：需要不含凭据和查询参数的 HTTPS tarball 地址");
  }
  return { version, integrity, source: tarball };
}

// 一次预览共用一份锁解析（包括并发查询及缺锁）；确认和下一次启动另建读取器。
export function createRequirements() {
  const locks = new Map<string, ReturnType<typeof readLock>>();
  return async (path: string, name: string): Promise<Requirement> => {
    const directory = await realpath(path);
    const manifest = join(directory, "package.json");
    checkPackageName(name, manifest);
    const text = await readText(manifest);
    if (text === undefined) return { kind: "absent", manifest };
    const data = packageManifest(manifest, text);
    // JSON.parse 保留最后一个同名字段，无法据此排除重复声明。
    parseMapping(manifest, text, "json");
    const declared = declaration(data, manifest, name);
    if (!declared) return { kind: "absent", manifest };
    const { root } = await packageLocation({ directory, text, data });
    const lock = join(root, "pnpm-lock.yaml");
    let pending = locks.get(lock);
    if (!pending) {
      pending = readLock(lock);
      locks.set(lock, pending);
    }
    const parsed = await pending;
    if (!parsed) {
      if (!validRange(declared.specifier)) throw new Error(manifest + "：缺少 " + lock + "，无锁时需要 SemVer 版本或范围");
      return { kind: "unlocked", ...declared };
    }
    return { kind: "locked", ...declared, lock, ...resolution(parsed, lock, root, directory, name, declared) };
  };
}
