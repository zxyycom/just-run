import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { inputPaths, nested } from "@just-run/contracts/slots";
import { fingerprint } from "@just-run/paths/fingerprint";
import { claimStdin, withStdinFile, type Stdin } from "./source.ts";
import { child, object, type Json } from "@just-run/contracts/values";
import { maxDocumentBytes } from "@just-run/dsl/document";
import { expandUnscheduled } from "@just-run/dsl/tasks";

type Resolver = (id: string) => string | Promise<string>;
export type Resolvers = { eagle?: Resolver; library?: Resolver; stdin?: Stdin; signal?: AbortSignal };
type Upload = (digest: string, path: string) => Promise<void>;

// 一个回调对应同一连接和授权范围。只共享在途补件，完成后下一批仍要查缺。
const pending = new WeakMap<Upload, Map<string, Promise<void>>>();

async function supply(upload: Upload, digest: string, path: string) {
  let active = pending.get(upload);
  if (!active) pending.set(upload, active = new Map());
  const current = active.get(digest);
  if (current) return current;
  const transfer = upload(digest, path);
  active.set(digest, transfer);
  try {
    await transfer;
  } finally {
    active.delete(digest);
  }
}

// 只把服务声明的损坏作为协议错误，不能把本地请求或文件授权失败归到 /slots。
export class InvalidSlots extends Error {}

function readSlots(value: unknown) {
  const registry = new Map<string, { slots: string[]; opaque?: string[] }>();
  if (!object(value)) throw new InvalidSlots("调度器未提供调用槽");
  for (const [name, entry] of Object.entries(value)) {
    const at = "调用槽 " + name;
    try {
      if (Array.isArray(entry)) registry.set(name, { slots: inputPaths(entry, at) });
      else {
        if (!object(entry) || Object.keys(entry).some(key => key !== "slots" && key !== "opaque")) {
          throw new Error(at + "：需要槽位数组或 slots、opaque 声明");
        }
        registry.set(name, { slots: inputPaths(entry.slots, at), opaque: inputPaths(entry.opaque, at + ".opaque") });
      }
    } catch (cause) {
      throw new InvalidSlots(cause instanceof Error ? cause.message : at + " 无效", { cause });
    }
  }
  return registry;
}

// 省略基准目录时只检查声明，不允许读本地文件。普通数据中的同名字段不触发读取。
export async function prepareInputs(
  request: Json,
  slots: unknown,
  upload: Upload,
  base?: string,
  resolvers: Resolvers = {},
): Promise<Json> {
  const { signal, stdin } = resolvers;
  signal?.throwIfAborted();
  // 展开与本地调用使用同一套槽位和合并规则；客户端不加载或执行服务插件。
  const registry = readSlots(slots);
  const { tasks, schedule, kind } = object(request) && Object.hasOwn(request, "schedule")
    ? (await import("@just-run/dsl/request")).expandRequest(request, registry)
    : expandUnscheduled(request, registry);
  signal?.throwIfAborted();
  const root = typeof base === "string" && base.trim() && !base.includes("\0") ? resolve(base) : undefined;
  type Source = { target: Record<string, Json>; key: string; location: string; base: string };
  const inputs: (Source & { value: string; lookup?: Resolver })[] = [];
  let stream: (Source & { stdin: Stdin }) | undefined;

  function collect(action: string, input: Json, at: string) {
    const binding = registry.get(action);
    if (!binding) throw new Error(at + "：服务未绑定该实例，无法确认输入槽位");
    const calls = nested(binding, input);
    const paths = new Set(Array.from(calls.values(), call => call.path));
    for (const [target, call] of calls) {
      // 父实例同时声明短槽和深槽时，遇到调用边界就只认子实例自己的槽。
      let parent = call.path.lastIndexOf("/");
      while (parent > 0 && !paths.has(call.path.slice(0, parent))) {
        parent = call.path.lastIndexOf("/", parent - 1);
      }
      if (parent > 0) continue;
      const location = child(at + call.path, "$" + call.action);
      const kind = call.action;
      if (kind !== "file" && kind !== "eagle" && kind !== "library") {
        collect(kind, call.input, location);
        continue;
      }
      if (!root) throw new Error(location + "：本地输入需要 --inputs 授权和基准目录");
      let value = call.input;
      let directory = root;
      // 基准只在显式的文件表达式里生效，不拿业务对象中的同名字段改变授权目标。
      if (kind === "file" && object(value)) {
        const { path, baseDir } = value;
        if (Object.keys(value).some(key => key !== "path" && key !== "baseDir") ||
            typeof baseDir !== "string" || !baseDir.trim() || baseDir.includes("\0")) {
          throw new Error(location + "：文件对象需要 path 和非空 baseDir");
        }
        directory = resolve(root, baseDir);
        value = path;
      }
      if (!object(target) || typeof value !== "string" || !value.trim() || value.includes("\0")) {
        throw new Error(location + "：本地输入需要非空路径或 ID");
      }
      const source = { target, key: "$" + kind, location, base: directory };
      if (kind === "file" && value === "-") {
        stream = { ...source, stdin: claimStdin(stdin, location) };
        continue;
      }
      const lookup = kind === "file" ? undefined : resolvers[kind];
      if (kind !== "file" && typeof lookup !== "function") {
        throw new Error(location + "：未授权本地解析或缺少解析器");
      }
      inputs.push({ ...source, value, lookup });
    }
  }

  // 整批先查声明和授权，再读本地文件，全部可读后才允许向服务传入。
  for (const task of tasks) collect(task.action, task.input, task.id + " $" + task.action);
  if (base === undefined) return request;
  if ((inputs.length || stream) && typeof upload !== "function") throw new Error("本地输入需要获准的传入方法");
  type Ref = Awaited<ReturnType<typeof fingerprint>>;
  const files = new Map<string, { path: string; at: string }>();
  function attach(source: Source, path: string, ref: Ref) {
    const { target, location, base } = source;
    files.set(ref.sha256, { path, at: location + "（基准 " + base + "）" });
    delete target[source.key];
    Object.assign(target, ref);
  }

  // 变体可重复使用同一文件。解析器可能改写任意原件，不能跨解析复用旧路径的摘要。
  const byPath = new Map<string, Ref>();
  for (const source of inputs) {
    const { location, base, value, lookup } = source;
    signal?.throwIfAborted();
    try {
      let local = value;
      if (lookup) {
        local = await lookup(value);
        signal?.throwIfAborted();
        if (typeof local !== "string" || !local.trim() || local.includes("\0")) throw new Error();
        byPath.clear();
      }
      const path = resolve(base, local);
      let ref = byPath.get(path);
      if (!ref) {
        if (!(await stat(path)).isFile()) throw new Error();
        signal?.throwIfAborted();
        ref = await fingerprint(createReadStream(path, { signal }));
        byPath.set(path, ref);
      }
      attach(source, path, ref);
    } catch {
      signal?.throwIfAborted();
      throw new Error(location + "（基准 " + base + "）：本地输入解析或读取失败，请检查原件和访问权限");
    }
  }

  async function transfer() {
    signal?.throwIfAborted();
    // 仅发送实际任务，不把 defs、被覆盖的模板路径或本地库 ID 带到服务。
    const rows = tasks.map(({ id, action, input }) => ({ id, run: { ["$" + action]: input } }));
    const result: Record<string, Json> = kind === "run" ? { run: rows[0].run } : { tasks: rows };
    if (schedule) result.schedule = { ...schedule };
    if (Buffer.byteLength(JSON.stringify(result)) > maxDocumentBytes) throw new Error("交接后的请求超过 1 MiB");
    for (const [digest, { path, at }] of files) {
      signal?.throwIfAborted();
      try {
        await supply(upload, digest, path);
      } catch (cause) {
        signal?.throwIfAborted();
        const error = new Error(at + "：附件传输失败", { cause });
        if (object(cause) && typeof cause.statusCode === "number") Object.assign(error, { statusCode: cause.statusCode });
        throw error;
      }
    }
    signal?.throwIfAborted();
    return result;
  }

  const pendingStdin = stream;
  if (!pendingStdin) return transfer();
  return withStdinFile(pendingStdin.stdin, (path, ref) => {
    attach(pendingStdin, path, ref);
    return transfer();
  }, signal);
}
