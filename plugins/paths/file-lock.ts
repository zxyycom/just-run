import { hash } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";

export function isLockConflict(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && "code" in cause && cause.code === "EADDRINUSE";
}

// 以规范路径命名本机互斥端点。进程意外退出时，Windows 管道和 Linux 抽象套接字随之释放。
export async function lockStore(file: string) {
  await mkdir(dirname(file), { recursive: true });
  const path = join(await realpath(dirname(file)), basename(file));
  const identity = hash("sha256", process.platform === "win32" ? path.toLowerCase() : path);
  const address = process.platform === "win32" ? "\\\\.\\pipe\\just-run-" + identity
    : process.platform === "linux" ? "\0just-run-" + identity : path + ".lock";
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", (cause: NodeJS.ErrnoException) => {
      reject(new Error(path + "：无法建立独占锁，" + (cause.code ?? cause.message), { cause }));
    });
    server.listen({ path: address, exclusive: true }, resolve);
  });
  const unlock = () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return { path, unlock };
}
