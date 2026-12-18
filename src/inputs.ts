import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { nested } from "./bindings.ts";
import { fingerprint } from "./blobs.ts";
import { inputPaths } from "./config.ts";
import { child, object, type Json } from "./model.ts";
import { expandRequest } from "./request.ts";

type Resolver = (id: string) => string | Promise<string>;
export type Resolvers = { eagle?: Resolver; library?: Resolver };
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
  // 展开与本地调用使用同一套槽位和合并规则；客户端不加载或执行服务插件。
  const registry = readSlots(slots);
  const { tasks, schedule } = expandRequest(request, registry);
  const inputs: { target: Record<string, Json>; location: string; value: string; lookup?: Resolver }[] = [];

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
      if (!object(target) || typeof call.input !== "string" || !call.input.trim()) {
        throw new Error(location + "：本地输入需要非空路径或 ID");
      }
      if (!base) throw new Error(location + "：本地输入需要 --inputs 授权");
      const lookup = kind === "file" ? undefined : resolvers[kind];
      if (kind !== "file" && typeof lookup !== "function") {
        throw new Error(location + "：未授权本地解析或缺少解析器");
      }
      inputs.push({ target, location, value: call.input, lookup });
    }
  }

  // 整批先查声明和授权，再读本地文件，全部可读后才允许向服务传入。
  for (const task of tasks) collect(task.action, task.input, task.id + " $" + task.action);
  if (base === undefined) return request;
  if (inputs.length && (typeof upload !== "function" || typeof base !== "string" || !base)) {
    throw new Error("本地输入需要获准的传入方法和基准目录");
  }
  const files = new Map<string, string>();
  for (const { target, location, value, lookup } of inputs) {
    try {
      const local = lookup ? await lookup(value) : value;
      if (typeof local !== "string" || !local.trim()) throw new Error();
      const path = resolve(base, local);
      if (!(await stat(path)).isFile()) throw new Error();
      const ref = await fingerprint(createReadStream(path));
      files.set(ref.sha256, path);
      delete target[Object.keys(target)[0]];
      Object.assign(target, ref);
    } catch {
      throw new Error(location + "：本地输入解析或读取失败，请检查原件和访问权限");
    }
  }
  for (const [digest, path] of files) await supply(upload, digest, path);

  // 仅发送实际任务，不把 defs、被覆盖的模板路径或本地库 ID 带到服务。
  const rows = tasks.map(({ id, action, input }) => ({ id, run: { ["$" + action]: input } }));
  const result: Record<string, Json> = object(request) && "run" in request && !("variants" in request)
    ? { run: rows[0].run } : { tasks: rows };
  if (schedule) result.schedule = { ...schedule };
  return result;
}
