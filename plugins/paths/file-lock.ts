import { hash } from "node:crypto";
import { once } from "node:events";
import { mkdir, realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";

class LockError extends Error {
  readonly conflict: boolean;

  constructor(path: string, cause: unknown) {
    const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
    const reason = typeof code === "string" ? code : cause instanceof Error ? cause.message : "监听失败";
    super(path + "：无法建立独占锁，" + reason, { cause });
    this.conflict = code === "EADDRINUSE";
  }
}

export function isLockConflict(error: unknown) {
  return error instanceof LockError && error.conflict;
}

// 以规范路径命名本机互斥端点。进程意外退出时，Windows 管道和 Linux 抽象套接字随之释放。
export async function lockStore(file: string) {
  await mkdir(dirname(file), { recursive: true });
  const path = join(await realpath(dirname(file)), basename(file));
  const identity = hash("sha256", process.platform === "win32" ? path.toLowerCase() : path);
  const address = process.platform === "win32" ? "\\\\.\\pipe\\just-run-" + identity
    : process.platform === "linux" ? "\0just-run-" + identity : path + ".lock";
  const server = createServer(socket => socket.destroy());
  try {
    await once(server.listen({ path: address, exclusive: true }), "listening");
  } catch (cause) {
    throw new LockError(path, cause);
  }
  const unlock = () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return { path, unlock };
}
