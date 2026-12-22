import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { originals } from "./originals.ts";
import { references, type ObjectRef } from "./references.ts";
import { destination, localAbsolute } from "./settings.ts";

const execute = promisify(execFile);

function realPath(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    throw Error("请核对文件根目录和目录内可读取的相对文件路径");
  }
}

export function localPaths(paths: unknown, root: string | undefined) {
  if (!localAbsolute(root)) throw Error("请设置本机文件根目录的绝对路径");
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 32) throw Error("每批需要 1–32 个文件");
  const base = realPath(root);
  return paths.map((path: unknown, i) => {
    if (typeof path !== "string" || !path || path.length > 1024
        || isAbsolute(path) || /[:\0]/.test(path) || path.split(/[\\/]/).includes("..")) {
      throw Error(`第 ${i + 1} 项须为根目录内的相对文件路径`);
    }
    const file = realPath(join(base, path));
    const name = relative(base, file);
    if (!name || name === ".." || name.startsWith(".." + sep) || isAbsolute(name)) {
      throw Error(`第 ${i + 1} 项的相对文件路径须指向根目录内的文件`);
    }
    return file;
  });
}

export function localBatch(input: unknown, root: string | undefined) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 1 || !("files" in input) || !Array.isArray(input.files)
      || input.files.length < 1 || input.files.length > 32) throw Error("每批需要 1–32 个文件");
  const files = input.files.map((ref: unknown) => {
    if (!ref || typeof ref !== "object" || !("path" in ref) || !("sha256" in ref)
        || typeof ref.sha256 !== "string" || Object.keys(ref).length !== 2) throw Error("清单每项需要 path 和 sha256");
    return { path: ref.path, sha256: ref.sha256 };
  });
  return originals(localPaths(files.map(item => item.path), root), files.map(item => item.sha256));
}

function count(value: unknown, key: "localHits" | "confirmed") {
  const n: unknown = value && typeof value === "object" && Reflect.get(value, key);
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw Error("invalid count");
  return n;
}

export type Operation = "put" | "prepare" | "resolve" | "url";
type Preparation = Exclude<Operation, "url">;

// 清单走匿名管道，文件只由持有根目录绑定的执行端读取。
async function executeLocal(directory: string, mode: Operation, input: unknown, signal: AbortSignal, env = process.env) {
  signal.throwIfAborted();
  try {
    const manifest = JSON.stringify(input);
    const child = execute("bun", ["--no-env-file", join(directory, "worker.ts"), mode], {
      signal, env, windowsHide: true, maxBuffer: 128 * 1024,
    });
    const pipe = child.child.stdin;
    if (!pipe) {
      await child;
      throw Error("missing input pipe");
    }
    const [{ stdout }] = await Promise.all([child, pipeline([manifest], pipe)]);
    return stdout;
  } catch (error) {
    signal.throwIfAborted();
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === 2) throw Error("文件或引用预检失败，请核对相对路径、SHA-256、授权域和对象元数据");
    if (code === 3) throw Error("无法绑定私有存储，请核对本机凭据和端点");
    if (code === 4) throw Error("未全部确认，请核对存储权限、对象元数据及清理期限");
    if (code === 5) throw Error("对象已缺失，请用原件重新 prepare");
    throw Error("无法执行存储动作或读取结果，请核对 Bun 和插件文件");
  }
}

function expectedItems(mode: Preparation, input: unknown): unknown[] {
  if (mode === "put") {
    if (!Array.isArray(input) || !input.every(path => typeof path === "string")) throw Error("请提供文件路径列表");
    return input;
  }
  const key = mode === "resolve" ? "objects" : "files";
  const items: unknown = input && typeof input === "object" && Reflect.get(input, key);
  if (!Array.isArray(items)) throw Error("请提供 " + key + " 数组");
  return items;
}

function matchesReceipt(ref: ObjectRef, expected: unknown, mode: "prepare" | "resolve") {
  if (!expected || typeof expected !== "object" || !("sha256" in expected)
      || typeof expected.sha256 !== "string" || expected.sha256.toLowerCase() !== ref.sha256) return false;
  return mode === "prepare" || ("key" in expected && ref.key === expected.key
    && "size" in expected && ref.size === expected.size
    && "mediaType" in expected && ref.mediaType === expected.mediaType);
}

export async function prepareLocal(directory: string, mode: Preparation, input: unknown, signal: AbortSignal, env = process.env) {
  signal.throwIfAborted();
  const expected = expectedItems(mode, input);
  const target = destination(env);
  const output = await executeLocal(directory, mode, input, signal, env);
  try {
    const raw: unknown = JSON.parse(output);
    const objects = references(raw, target);
    // put 以执行端实际读取的版本为准；其余操作逐项核对调用方指定的版本。
    if (expected.length !== objects.length) throw Error();
    if (mode !== "put" && !objects.every((ref, i) => matchesReceipt(ref, expected[i], mode))) throw Error();
    const localHits = count(raw, "localHits");
    const confirmed = count(raw, "confirmed");
    const unique = new Map(objects.map(ref => [ref.sha256, ref.size]));
    if (localHits + confirmed !== unique.size) throw Error();
    return {
      files: objects.length, distinct: unique.size, bytes: [...unique.values()].reduce((sum, size) => sum + size, 0),
      confirmed, localHits, objects, keys: objects.map(ref => ref.key),
    };
  } catch {
    throw Error("存储确认结果与文件清单不符");
  }
}

export function linkLocal(directory: string, input: unknown, signal: AbortSignal) {
  if (process.stdout.isTTY) throw Error("临时链接只允许输出到受信管道");
  return executeLocal(directory, "url", input, signal);
}
