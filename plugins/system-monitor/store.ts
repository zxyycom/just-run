import { hash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, readlink, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { MonitorStoreError, openBlocks } from "./blocks.ts";

export { MonitorStoreError };
const compress = promisify(gzip);
const blockBytes = 64 * 1024;
const blockMs = 300_000;
const busy = "监控目录已占用；请核实原记录任务及 .recording";

// 与 JR 状态库相同，本机端点随进程退出释放。独立插件不能依赖宿主源码。
async function lockRecording(path: string, session: string, rotate: boolean) {
  if (!rotate || (process.platform !== "win32" && process.platform !== "linux")) {
    const handle = await open(path, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") throw new MonitorStoreError(busy);
      throw error;
    });
    try {
      await using marker = handle;
      await marker.writeFile(session);
    } catch (error) {
      await unlink(path);
      throw error;
    }
    return () => unlink(path);
  }
  const windows = process.platform === "win32";
  const scope = windows ? path.toLowerCase() : (await readlink("/proc/self/ns/net")) + ":" + path;
  const id = hash("sha256", scope);
  const address = (windows ? "\\\\.\\pipe\\jr-monitor-" : "\0jr-monitor-") + id;
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", cause => reject(new MonitorStoreError(busy, { cause })));
    server.listen({ path: address, exclusive: true }, resolve);
  });
  const close = () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  try {
    // 先独占，再认领本端点的标记。预写后硬链接发布，崩溃不留下半个占用凭据。
    const marker = "rotate:" + id;
    const tmp = path + "." + id + ".tmp";
    await unlink(tmp).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    await writeFile(tmp, marker, { flag: "wx", mode: 0o600 });
    try {
      await link(tmp, path).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
        const file = await lstat(path);
        if (!file.isFile() || file.size !== marker.length || await readFile(path, "utf8") !== marker) {
          throw new MonitorStoreError(busy);
        }
      });
    } finally {
      await unlink(tmp);
    }
    return async () => {
      try {
        await unlink(path);
      } finally {
        await close();
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function withStore<T>(work: (store: ReturnType<typeof chunkWriter>) => Promise<T>, byteLimit = 32 * 1024 * 1024) {
  const configured = process.env.JR_SYSTEM_MONITOR_ROOT;
  if (!configured || !isAbsolute(configured)) throw new MonitorStoreError("请为 JR_SYSTEM_MONITOR_ROOT 指定宿主专用绝对目录");
  const root = resolve(configured);
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory() || relative(root, await realpath(root))) {
    throw new MonitorStoreError("监控目录不可经由链接");
  }
  const rotate = process.env.JR_SYSTEM_MONITOR_ROTATE === "1";
  const limit = Math.min(byteLimit, (rotate ? 31 : 32) * 1024 * 1024);
  const session = randomUUID();
  const release = await lockRecording(join(root, ".recording"), session, rotate);
  try {
    const { remaining, reclaim } = await openBlocks(root, session, limit, rotate);
    const writer = chunkWriter(root, session, remaining, reclaim);
    try {
      return await work(writer);
    } finally {
      await writer.flush();
    }
  } finally {
    await release();
  }
}

export function chunkWriter(root: string, session: string, remaining: number, reclaim?: (bytes: number) => Promise<number>) {
  let chunks = 0, compressedBytes = 0, rawBytes = 0, seq = 0, start = 0;
  let pending = "", bytes = 0;
  let compressMs = 0, writeMs = 0;
  let failure: { cause: unknown } | undefined;
  async function flush() {
    if (!pending) return;
    const raw = pending;
    pending = "";
    bytes = 0;
    try {
      await publish(raw);
    } catch (cause) {
      // 可能已认领旧块，也可能已写入暂存。取消收尾不能跳过失败行再用同一块号。
      failure = { cause };
      throw cause;
    }
  }
  async function publish(raw: string) {
    const started = performance.now();
    const data = await compress(raw, { level: 6 });
    const compressed = performance.now();
    compressMs += compressed - started;
    if (data.length > remaining && reclaim) remaining = await reclaim(data.length);
    if (data.length > remaining) throw new MonitorStoreError("监控目录已达容量上限，请先收取已封存的数据");
    const file = join(root, session + "-" + String(chunks).padStart(8, "0") + ".jsonl.gz");
    await writeFile(file + ".tmp", data, { flag: "wx", mode: 0o600, flush: true });
    await rename(file + ".tmp", file);
    remaining -= data.length;
    writeMs += performance.now() - compressed;
    compressedBytes += data.length;
    chunks++;
  }
  async function append(stream: "host" | "gpu" | "state", atMs: number, monotonicMs: number, values: object) {
    if (failure) throw failure.cause;
    const line = JSON.stringify({ session, seq, stream, atMs, monotonicMs, values }) + "\n";
    const length = Buffer.byteLength(line);
    if (length > blockBytes) throw new Error("监控记录超过块上限");
    if (bytes + length > blockBytes || monotonicMs - start >= blockMs) await flush();
    if (!pending) start = monotonicMs;
    pending += line;
    bytes += length;
    rawBytes += length;
    seq++;
  }
  return { session, append, flush, stats: () => ({ session, chunks, compressedBytes, rawBytes,
    compressMs: Math.round(compressMs), writeMs: Math.round(writeMs) }) };
}
