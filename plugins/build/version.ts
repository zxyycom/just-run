import { isUtf8 } from "node:buffer";
import { open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep, win32 } from "node:path";
import { randomUUID } from "node:crypto";
import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";
import { relativeWithin, checkDirectory, regularFile } from "../install/artifact-store.ts";
import { exactVersion } from "../install/release.ts";
import { absent } from "../install/sources.ts";
import type { ProjectDefinition } from "../project/manifest.ts";
import { isStringArray, plainObject } from "../../packages/runtime/core/model.ts";
import { packageName } from "../pnpm/package-name.ts";
import { maxDocumentBytes, parseRequest } from "../dsl/request.ts";

export function withVersion(definition: ProjectDefinition, version: string): ProjectDefinition {
  exact(version, "version");
  return {
    ...definition, version,
    doc: { ...definition.doc, version },
    settings: definition.settings && { ...definition.settings, version },
  };
}

type File = {
  path: string;
  source: string;
  map: YAMLMap;
  edits: Map<number, { end: number; value: string }>;
  updatedBytes: number;
  mode: number;
};

function exact(value: unknown, label: string): string {
  if (!exactVersion(value)) {
    throw new Error(`${label}：需要精确的 SemVer 版本`);
  }
  return value;
}

function strings(value: unknown, label: string): string[] {
  if (!isStringArray(value) || value.some(item => !item)) throw new Error(`${label}：需要文件路径数组`);
  return [...value];
}

function field(file: File, map: YAMLMap, key: string, label: string) {
  const node = map.get(key, true);
  if (!isScalar(node) || typeof node.value !== "string" || !node.range) throw new Error(`${label}：需要直接声明的字符串`);
  if (!node.value.trim()) throw new Error(`${label}：需要非空字符串`);
  const [start, end] = node.range;
  if (!["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(node.type ?? "")
    || /[\r\n]/.test(node.value) || /[\r\n]/.test(file.source.slice(start, end))) {
    throw new Error(`${label}：不支持多行标量`);
  }
  return { file, label, start, end, type: node.type, value: node.value };
}

export async function version(input: unknown) {
  if (!plainObject(input)) throw new Error("version：需要参数对象");
  const allowed = ["project", "version", "sameVersion", "dependencies", "write"];
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new Error(`version：不支持参数 ${key}`);
  }
  if (typeof input.project !== "string" || !input.project.trim()) throw new Error("project：需要项目目录");
  const write = input.write;
  if (write !== undefined && typeof write !== "boolean") throw new Error("write：需要布尔值");
  const target = input.version === undefined ? undefined : exact(input.version, "version");
  if (write && !target) throw new Error("write：必须指定目标 version");
  const same = input.sameVersion === undefined ? [] : strings(input.sameVersion, "sameVersion");
  if (input.dependencies !== undefined && !plainObject(input.dependencies)) throw new Error("dependencies：需要包名到文件路径数组的映射");
  const dependencies = Object.entries(input.dependencies ?? {}).map(([name, paths]) => {
    packageName(name, "dependencies");
    return [name, strings(paths, `dependencies.${name}`)] as const;
  });
  const project = resolve(input.project);
  await checkDirectory(project, project);
  const root = await realpath(project);
  const files = new Map<string, File>();
  async function load(path: string, kind?: "package") {
    if (isAbsolute(path) || win32.isAbsolute(path) || path.includes(":") || path.includes("\\")
      || path.split("/").some(part => part === ".." || part === "")) {
      throw new Error(`路径越界或无效：${path}`);
    }
    const absolute = resolve(root, path);
    if (!relativeWithin(root, absolute)) throw new Error(`路径越界：${path}`);
    const name = basename(absolute);
    if (name !== "package.json" && (kind === "package" || name !== "jr.yaml")) {
      throw new Error(`文件类型不支持：${path}`);
    }
    const existing = files.get(absolute);
    if (existing) return existing;
    await checkDirectory(dirname(absolute), root);
    const info = await regularFile(absolute);
    if (!info) throw new Error(`${path}：文件不存在`);
    const canonical = await realpath(absolute);
    if (!relativeWithin(root, canonical)) throw new Error(`路径越界：${path}`);
    const known = files.get(canonical);
    if (known) return known;
    if (info.size > BigInt(maxDocumentBytes)) throw new Error(`${path}：超过清单大小限制`);
    const bytes = await readFile(absolute);
    if (!isUtf8(bytes)) throw new Error(`${path}：需要 UTF-8 文本`);
    const source = bytes.toString("utf8");
    // 先遵守 JR 读取清单时的语法限制，再从语法树取原文位置，不重新序列化整个文件。
    try {
      parseRequest(source, name === "package.json" ? "json" : "yaml");
    } catch (cause) {
      throw new Error(`${path}：${cause instanceof Error ? cause.message : "解析失败"}`, { cause });
    }
    const doc = parseDocument(source, { uniqueKeys: false });
    if (doc.errors.length || !isMap(doc.contents)) throw new Error(`${path}：需要对象`);
    const file: File = {
      path: absolute, source, updatedBytes: bytes.length, map: doc.contents, edits: new Map(), mode: Number(info.mode & 0o777n),
    };
    files.set(canonical, file);
    return file;
  }
  async function component(path: string) {
    const file = await load(path);
    const node = field(file, file.map, "version", `${path} version`);
    if (basename(file.path) !== "jr.yaml" || node.value !== "./package.json#/version") return node;
    const sibling = join(dirname(path), "package.json").split(sep).join("/");
    const pkg = await load(sibling, "package");
    return field(pkg, pkg.map, "version", `${sibling} version`);
  }

  const primary = await component("jr.yaml");
  const current = exact(primary.value, primary.label);
  const result = target ?? current;
  function select({ file, label, start, end, type, value }: ReturnType<typeof field>) {
    if (!target && value !== current) throw new Error(`${label}：版本漂移，期望 ${current}`);
    if (value === result || file.edits.has(start)) return;
    let replacement = result;
    if (type === "QUOTE_DOUBLE") replacement = JSON.stringify(result);
    if (type === "QUOTE_SINGLE") replacement = `'${result}'`;
    file.updatedBytes += Buffer.byteLength(replacement) - Buffer.byteLength(file.source.slice(start, end));
    file.edits.set(start, { end, value: replacement });
  }
  select(primary);
  for (const path of same) {
    const node = await component(path);
    exact(node.value, node.label);
    select(node);
  }
  for (const [name, paths] of dependencies) for (const path of paths) {
    const file = await load(path, "package");
    let found = false;
    for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const node = file.map.get(section, true);
      if (node === undefined) continue;
      if (!isMap(node)) throw new Error(`${path} ${section}：需要对象`);
      if (!node.has(name)) continue;
      found = true;
      select(field(file, node, name, `${path} ${section}.${name}`));
    }
    if (!found) throw new Error(`${path}：未声明依赖 ${name}`);
  }
  for (const file of files.values()) {
    if (file.updatedBytes > maxDocumentBytes) throw new Error(`${file.path}：写回后将超过清单大小限制`);
  }
  if (write) await writeVersions(root, files.values());
  return { version: result };
}

async function writeVersions(root: string, files: Iterable<File>) {
  const staged: { file: File; temp: string; backup: string; changed: boolean }[] = [];
  const created = new Set<string>();
  let failure: unknown;
  async function create(path: string, data: string, mode: number) {
    const handle = await open(path, "wx", mode);
    created.add(path);
    try {
      await handle.writeFile(data);
      // open 会应用 umask；交付给原路径的文件和恢复副本都应保留原权限。
      if (process.platform !== "win32") await handle.chmod(mode);
    } finally {
      await handle.close();
    }
  }
  try {
    for (const file of files) {
      if (!file.edits.size) continue;
      const parts: string[] = [];
      let offset = 0;
      for (const [start, edit] of [...file.edits].sort(([a], [b]) => a - b)) {
        parts.push(file.source.slice(offset, start), edit.value);
        offset = edit.end;
      }
      parts.push(file.source.slice(offset));
      const suffix = `.jr-version-${randomUUID()}`;
      const item = { file, temp: file.path + suffix, backup: file.path + suffix + ".bak", changed: false };
      await create(item.temp, parts.join(""), file.mode);
      await create(item.backup, file.source, file.mode);
      staged.push(item);
    }
    // 前一项替换也有异步等待；在各自替换前核对，避免覆盖这期间变动的后续文件。
    for (const item of staged) {
      const { path, source } = item.file;
      await checkDirectory(dirname(path), root);
      if (!await regularFile(path) || !(await readFile(path)).equals(Buffer.from(source))) {
        throw new Error(`${path}：预查后文件发生变化`);
      }
      await rename(item.temp, path);
      created.delete(item.temp);
      item.changed = true;
    }
  } catch (error) {
    const failures: unknown[] = [];
    for (const item of staged.filter(item => item.changed).reverse()) {
      created.delete(item.backup);
      try {
        await rename(item.backup, item.file.path);
      } catch (rollback) {
        failures.push(new Error(`${item.file.path}：回滚失败，备份保留在 ${item.backup}`, { cause: rollback }));
      }
    }
    if (failures.length) {
      failure = new AggregateError([error, ...failures], "版本写入失败且回滚未完成；保留备份供恢复");
    } else failure = error;
  }
  const cleanupErrors: unknown[] = [];
  for (const path of created) {
    try { await unlink(path).catch(absent); } catch (error) { cleanupErrors.push(error); }
  }
  if (cleanupErrors.length) throw new AggregateError(failure === undefined ? cleanupErrors : [failure, ...cleanupErrors], "版本写入或清理失败");
  if (failure !== undefined) throw failure;
}
