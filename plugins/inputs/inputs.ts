import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { Task } from "@just-run/contracts";
import { readSlots, visitLocalInputs } from "@just-run/contracts/local-inputs";
import { object, type Json } from "@just-run/contracts/values";
import { documentValue, maxDocumentBytes } from "@just-run/dsl/document";
import { expandUnscheduled, inspectTasks } from "@just-run/dsl/tasks";
import { claimStdin, type Stdin } from "./stream.ts";

export { InvalidSlots } from "@just-run/contracts/local-inputs";

type Resolver = (id: string) => string | Promise<string>;
export type Resolvers = { eagle?: Resolver; library?: Resolver; stdin?: Stdin; signal?: AbortSignal };
type Upload = (digest: string, path: string) => Promise<void>;
type Source = { target: Record<string, Json>; key: string; location: string; base: string };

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

function validPathOrId(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !value.includes("\0");
}

// 整批先查声明、解析授权和标准输入归属。此阶段不打开流、不解析 ID、不读原件。
function collectInputs(
  tasks: readonly Task[], registry: ReturnType<typeof readSlots>, base: string | undefined,
  resolvers: Pick<Resolvers, "eagle" | "library">, stdin: Stdin | undefined,
) {
  const inputBase = validPathOrId(base) ? resolve(base) : undefined;
  const inputs: (Source & { value: string; lookup?: Resolver })[] = [];
  let stream: (Source & { stdin: Stdin }) | undefined;

  visitLocalInputs(tasks, registry, ({ kind, value, target, location }) => {
    if (!inputBase) throw new Error(location + "：本地输入需要 --inputs 授权和基准目录");
    let directory = inputBase;
    // 基准只在显式的文件表达式里生效，不拿业务对象中的同名字段改变授权目标。
    if (kind === "file" && object(value)) {
      const { path, baseDir } = value;
      if (Object.keys(value).some(key => key !== "path" && key !== "baseDir") || !validPathOrId(baseDir)) {
        throw new Error(location + "：文件对象需要 path 和非空 baseDir");
      }
      directory = resolve(inputBase, baseDir);
      value = path;
    }
    if (!object(target) || !validPathOrId(value)) {
      throw new Error(location + "：本地输入需要非空路径或 ID");
    }
    const key = "$" + kind;
    if (kind === "file" && value === "-") {
      stream = { target, key, location, base: directory, stdin: claimStdin(stdin, location) };
      return;
    }
    const lookup = kind === "file" ? undefined : resolvers[kind];
    if (kind !== "file" && typeof lookup !== "function") {
      throw new Error(location + "：未授权本地解析或缺少解析器");
    }
    inputs.push({ target, key, location, base: directory, value, lookup });
  });
  return { inputs, stream };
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
  const registry = readSlots(slots);
  const { tasks, schedule, kind } = object(request) && Object.hasOwn(request, "schedule")
    ? (await import("@just-run/dsl/request")).expandRequest(request, registry)
    : expandUnscheduled(request, registry);
  signal?.throwIfAborted();
  const { inputs, stream } = collectInputs(tasks, registry, base, resolvers, stdin);
  if (base === undefined) return request;
  const files = new Map<string, { path: string; at: string }>();
  if (!inputs.length && !stream) return transfer();
  if (typeof upload !== "function") throw new Error("本地输入需要获准的传入方法");

  const { fingerprint } = await import("@just-run/paths/fingerprint");
  type Ref = Awaited<ReturnType<typeof fingerprint>>;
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
        if (!validPathOrId(local)) throw new Error();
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
    const invocation = ({ action, input }: Task) => ({ ["$" + action]: input });
    const result: Record<string, Json> = kind === "run" ? { run: invocation(tasks[0]) }
      : { tasks: tasks.map(task => ({ id: task.id, run: invocation(task) })) };
    if (schedule) result.schedule = { ...schedule };
    if (Buffer.byteLength(JSON.stringify(result)) > maxDocumentBytes) throw new Error("交接后的请求超过 1 MiB");
    if (files.size) {
      // 变体和附件改写会增加深度或节点，接收方展开时还要计入路径和字符串。调度已校验。
      documentValue(result, "交接后的请求");
      inspectTasks(result, registry);
    }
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

  if (!stream) return transfer();
  const { withStdinFile } = await import("./source.ts");
  return withStdinFile(stream.stdin, (path, ref) => {
    attach(stream, path, ref);
    return transfer();
  }, signal);
}
