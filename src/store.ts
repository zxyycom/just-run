import { hash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";

// 以规范路径命名本机互斥端点。进程意外退出时，Windows 管道和 Linux 抽象套接字随之释放。
async function lock(path: string) {
  const identity = hash("sha256", process.platform === "win32" ? path.toLowerCase() : path);
  const address = process.platform === "win32" ? "\\\\.\\pipe\\just-run-" + identity
    : process.platform === "linux" ? "\0just-run-" + identity : path + ".lock";
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", cause => reject(new Error(path + "：无法独占状态文件，请检查是否已有调度器", { cause })));
    server.listen({ path: address, exclusive: true }, resolve);
  });
  return () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function replace(path: string, content: string) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, content, { flag: "wx", mode: 0o600, flush: true });
    await rename(tmp, path);
  } catch (cause) {
    await unlink(tmp).catch(() => {});
    throw new Error(path + "：状态保存失败，已停止后续写入", { cause });
  }
}

export async function openStore(file: string) {
  await mkdir(dirname(file), { recursive: true });
  const path = join(await realpath(dirname(file)), basename(file));
  const unlock = await lock(path);
  let saved: unknown;
  try {
    const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (content !== undefined) saved = JSON.parse(content);
  } catch (cause) {
    await unlock();
    throw new Error(path + "：状态读取失败，请检查文件内容和权限", { cause });
  }

  let closed = false;
  let tail = Promise.resolve();
  // 入队前冻结正文。前一次失败时，其余排队的写入也一并拒绝。
  function enqueue(encode: () => string) {
    if (closed) return Promise.reject(new Error(path + "：状态文件已关闭"));
    const content = encode();
    tail = tail.then(() => replace(path, content));
    return tail;
  }
  return {
    saved,
    save: (value: unknown) => enqueue(() => JSON.stringify(value)),
    saveJson: (content: string) => enqueue(() => content),
    async close() {
      if (closed) return;
      closed = true;
      try {
        await tail;
      } finally {
        await unlock();
      }
    },
  };
}
