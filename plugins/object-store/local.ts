import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { FileInputError, maxBytes, originals } from "./originals.ts";
import { references, type ObjectRef } from "./references.ts";
import { destination, localAbsolute } from "./settings.ts";

const execute = promisify(execFile);

function realPath(path: string, item: number) {
  try {
    return realpathSync.native(path);
  } catch {
    throw new FileInputError(`第 ${item + 1} 项不可读，请核对文件根目录和相对路径`);
  }
}

function pathReader(root: string | undefined) {
  let base: string | undefined;
  return (path: unknown, i: number) => {
    if (!localAbsolute(root)) throw new FileInputError("请设置 OBJECT_STORE_ROOT 为本机绝对路径");
    base ??= realPath(root, i);
    if (typeof path !== "string" || !path || path.length > 1024
        || isAbsolute(path) || /[:\0]/.test(path) || path.split(/[\\/]/).includes("..")) {
      throw new FileInputError(`第 ${i + 1} 项须为根目录内的相对文件路径`);
    }
    const file = realPath(join(base, path), i);
    const name = relative(base, file);
    if (!name || name === ".." || name.startsWith(".." + sep) || isAbsolute(name)) {
      throw new FileInputError(`第 ${i + 1} 项的相对文件路径须指向根目录内的文件`);
    }
    return file;
  };
}

function batch(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) throw new FileInputError("每批需要 1–32 个文件");
  return value;
}

export function localPaths(paths: unknown, root: string | undefined) {
  return batch(paths).map(pathReader(root));
}

// 路径受 ROOT 约束；托管内容只能从执行端另外授权的 BLOBS 读取。
export function localBatch(input: unknown, env: NodeJS.ProcessEnv) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 1 || !("files" in input)) {
    throw new FileInputError("原件清单只接受 files 数组");
  }
  const path = pathReader(env.OBJECT_STORE_ROOT);
  const blobs = env.OBJECT_STORE_BLOBS;
  const files = batch(input.files).map((ref, i) => {
    if (!ref || typeof ref !== "object" || Object.keys(ref).length !== 2 || !("sha256" in ref)
        || typeof ref.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(ref.sha256)) {
      throw new FileInputError(`第 ${i + 1} 项需要 SHA-256 和 path 或 size`);
    }
    const sha256 = ref.sha256.toLowerCase();
    if ("path" in ref) return { file: path(ref.path, i), sha256 };
    if (!("size" in ref) || typeof ref.size !== "number" || !Number.isSafeInteger(ref.size)
        || ref.size < 1 || ref.size > maxBytes) throw new FileInputError(`第 ${i + 1} 项的 size 应为正整数字节数且不超过 10 MiB`);
    if (!localAbsolute(blobs)) throw new FileInputError("请为内容引用显式绑定 OBJECT_STORE_BLOBS 本机目录");
    return { file: join(blobs, sha256), sha256, size: ref.size };
  });
  const result = originals(files.map(item => item.file), files.map(item => item.sha256));
  for (const [i, { sha256, size }] of files.entries()) {
    if (size !== undefined && result.unique.get(sha256)?.size !== size) {
      throw new FileInputError(`第 ${i + 1} 项的 size 与内容不符`);
    }
  }
  return result;
}

function count(value: unknown, key: "localHits" | "confirmed") {
  const n: unknown = value && typeof value === "object" && Reflect.get(value, key);
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw Error("invalid count");
  return n;
}

export type Operation = "put" | "prepare" | "resolve" | "url";
type Preparation = Exclude<Operation, "url">;

function preflightError(error: unknown) {
  const output = error instanceof Error && "stdout" in error ? error.stdout : undefined;
  if (typeof output !== "string" || !output.trim()) {
    return Error("对象引用预检失败，请传入同域 put 或 prepare 回执，核对数量、授权域和元数据");
  }
  try {
    const detail: unknown = JSON.parse(output);
    if (detail && typeof detail === "object" && "inputError" in detail && typeof detail.inputError === "string") {
      return new FileInputError(detail.inputError);
    }
  } catch {
    // 内部协议异常时丢弃原始进程输出。
  }
  return Error("无法解析预检结果，请核对存储执行程序版本");
}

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
    if (code === 2) throw preflightError(error);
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
  if (mode === "prepare") return !("size" in expected) || expected.size === ref.size;
  return "key" in expected && ref.key === expected.key
    && "size" in expected && ref.size === expected.size
    && "mediaType" in expected && ref.mediaType === expected.mediaType;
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

export function linkLocal(directory: string, input: unknown, signal: AbortSignal, env: NodeJS.ProcessEnv) {
  if (process.stdout.isTTY) throw Error("临时链接只允许输出到受信管道");
  if (!input || typeof input !== "object" || !("objects" in input)) throw Error("出链仅接受对象引用，请先 put 或 prepare");
  destination(env);
  return executeLocal(directory, "url", input, signal, env);
}
