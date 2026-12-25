import { closeSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync,
  type Stats } from "node:fs";
import { dirname, join, parse, sep } from "node:path";

// 从绝对路径逐级检查，不能让已存在的目录链接把创建操作引到另一层。
function directory(file: string, create = false) {
  const dir = dirname(file);
  let path = parse(dir).root;
  for (const part of dir.slice(path.length).split(sep)) {
    path = join(path, part);
    let info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) {
      if (!create) return false;
      mkdirSync(path, { mode: 0o700, recursive: true });
      info = lstatSync(path);
    }
    if (!info.isDirectory()) throw Error(path + "：设置路径需要普通目录，不能经过链接");
  }
  return true;
}

function inspect(file: string) {
  if (!directory(file)) return;
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw Error(file + "：设置需要普通文件，不允许链接");
  return info;
}

export function read(file: string, maxBytes?: number) {
  const info = inspect(file);
  if (!info) return;
  if (maxBytes !== undefined && info.size > maxBytes) throw Error(file + "：文件超过大小限制");
  const bytes = readFileSync(file);
  if (maxBytes !== undefined && bytes.length > maxBytes) throw Error(file + "：文件超过大小限制");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw Error(file + "：设置必须是 UTF-8 文本");
  }
}

// 与读取设置一样逐级拒绝目录链接；只收集同级 YAML 文件。
export function yamlFiles(dir: string) {
  if (!directory(join(dir, "_"))) return [];
  return readdirSync(dir).filter(name => name.endsWith(".yaml")).sort().map(name => join(dir, name));
}

function discardCreated(file: string, created: Stats) {
  if (!directory(file)) return;
  const current = lstatSync(file, { throwIfNoEntry: false });
  if (current?.isFile() && current.dev === created.dev && current.ino === created.ino) unlinkSync(file);
}

// 只在成功独占创建之后才获得清理权，包括写到一半失败的情形。
export function create(file: string, text: string) {
  directory(file, true);
  const fd = openSync(file, "wx", 0o600);
  let created: Stats | undefined;
  try {
    try {
      created = fstatSync(fd);
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    return created;
  } catch (error) {
    if (created) discardCreated(file, created);
    throw error;
  }
}

export function initialize(file: string, text: string, schemaFile: string, schema: string) {
  if (inspect(file)) throw Error(file + "：设置已存在，不覆盖");
  if (inspect(schemaFile)) throw Error(schemaFile + "：Schema 已存在，不覆盖");
  const created = create(schemaFile, schema);
  try {
    create(file, text);
  } catch (error) {
    discardCreated(schemaFile, created);
    throw error;
  }
}

// 同目录独占暂存文件只串行化提交，不在等待编辑器时持锁。
export function save(file: string, original: string | undefined, text: string) {
  const lock = file + ".lock";
  const created = create(lock, text);
  let moved = false;
  try {
    if (read(file) !== original) throw Error(file + "：设置已被修改，请重试");
    if (original === undefined) {
      // 首次写入还可能与 init 竞争，不能覆盖另一方刚刚创建的文件。
      linkSync(lock, file);
    } else {
      renameSync(lock, file);
      moved = true;
    }
  } finally {
    if (!moved) discardCreated(lock, created);
  }
}

export function discardDraft(file: string) {
  // 编辑器也可能用原子替换保存，不能要求草稿仍是最初的 inode。
  if (directory(file) && lstatSync(file, { throwIfNoEntry: false })) unlinkSync(file);
}
