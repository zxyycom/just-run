import { execFile } from "node:child_process";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { FileInputError } from "./originals.ts";
import { references, type ObjectRef } from "./references.ts";
import { destination } from "./settings.ts";

const execute = promisify(execFile);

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
  // 为进程启动、本机取凭据和结果回传也设上限；执行端另有 60 秒存储超时。
  const deadline = AbortSignal.timeout(65_000);
  const stop = AbortSignal.any([signal, deadline]);
  try {
    const manifest = JSON.stringify(input);
    const child = execute("bun", ["--no-env-file", join(directory, "worker.ts"), mode], {
      signal: stop, env, windowsHide: true, maxBuffer: 128 * 1024,
    });
    const pipe = child.child.stdin;
    if (!pipe) {
      await child;
      throw Error("missing input pipe");
    }
    // 管道先断开不能掩盖执行端的失败；取消时也等进程及其 stdio 关闭。
    const closed = new Promise<void>(resolve => child.child.once("close", () => resolve()));
    const [result, written] = await Promise.allSettled([child, pipeline([manifest], pipe, { signal: stop }), closed]);
    if (result.status === "rejected") throw result.reason;
    if (written.status === "rejected") throw written.reason;
    stop.throwIfAborted();
    return result.value.stdout;
  } catch (error) {
    signal.throwIfAborted();
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (deadline.aborted || code === 7) throw Error("对象存储执行超时，请用原清单复查");
    if (code === 2) throw preflightError(error);
    if (code === 3) throw Error("无法绑定私有存储，请核对本机凭据和端点");
    if (code === 4) throw Error("未全部确认，请核对存储权限、对象元数据及清理期限");
    if (code === 5) throw Error("对象已缺失，请用原件重新 prepare");
    if (code === 6) throw Error("无法读写本机确认索引，请核对 OBJECT_STORE_INDEX 所在目录、权限及占用");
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
