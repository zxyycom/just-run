import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const compress = promisify(gzip);
const maxBytes = 32 * 1024 * 1024;
const blockBytes = 64 * 1024;
const blockMs = 300_000;

export class MonitorStoreError extends Error {}

export async function withStore<T>(work: (store: ReturnType<typeof chunkWriter>) => Promise<T>) {
  const configured = process.env.JR_SYSTEM_MONITOR_ROOT;
  if (!configured || !isAbsolute(configured)) throw new MonitorStoreError("请为 JR_SYSTEM_MONITOR_ROOT 指定宿主专用绝对目录");
  const root = resolve(configured);
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory() || relative(root, await realpath(root))) {
    throw new MonitorStoreError("监控目录不可经由链接");
  }
  const lock = join(root, ".recording");
  const handle = await open(lock, "wx", 0o600).catch(error => {
    if (error.code === "EEXIST") throw new MonitorStoreError("监控目录已占用；请核实原记录任务及 .recording");
    throw error;
  });
  try {
    const session = randomUUID();
    await handle.writeFile(session);
    let used = 0;
    for (const name of await readdir(root)) {
      if (name === ".recording") continue;
      const file = await lstat(join(root, name));
      if (!file.isFile() || !/^[a-f0-9-]{36}-\d{8}\.jsonl\.gz(?:\.tmp)?$/.test(name)) {
        throw new MonitorStoreError("监控需要仅存采样块的专用目录");
      }
      used += file.size;
    }
    if (used >= maxBytes) throw new MonitorStoreError("监控目录已达容量上限，请先收取已封存的数据");
    const writer = chunkWriter(root, session, maxBytes - used);
    try {
      return await work(writer);
    } finally {
      await writer.flush();
    }
  } finally {
    await handle.close();
    await unlink(lock);
  }
}

export function chunkWriter(root: string, session: string, budget: number) {
  let chunks = 0, compressedBytes = 0, rawBytes = 0, seq = 0, start = 0;
  let pending = "", bytes = 0;
  let compressMs = 0, writeMs = 0;
  async function flush() {
    if (!pending) return;
    const raw = pending;
    pending = "";
    bytes = 0;
    const started = performance.now();
    const data = await compress(raw, { level: 6 });
    const compressed = performance.now();
    compressMs += compressed - started;
    if (compressedBytes + data.length > budget) throw new MonitorStoreError("监控目录已达容量上限，请先收取已封存的数据");
    const file = join(root, session + "-" + String(chunks).padStart(8, "0") + ".jsonl.gz");
    await writeFile(file + ".tmp", data, { flag: "wx", mode: 0o600, flush: true });
    await rename(file + ".tmp", file);
    writeMs += performance.now() - compressed;
    compressedBytes += data.length;
    chunks++;
  }
  async function append(stream: "host" | "gpu" | "state", atMs: number, monotonicMs: number, values: object) {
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
