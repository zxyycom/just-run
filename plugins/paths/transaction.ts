import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { lockStore } from "./file-lock.ts";
import { regularFile } from "./index.ts";
import { pendingFile } from "./isolation.ts";

// 外层先持部署锁。实例启动者已持 .start 时只核对读屏障，不反向申请 Home 锁。
export type LockScope = { homes: string[]; workspaces?: string[]; configs?: string[] };

export async function withScopeLocks<T>(scope: LockScope, run: () => Promise<T>) {
  const keys = new Set<string>();
  for (const group of [
    scope.homes.map(dir => join(dir, pendingFile)),
    (scope.workspaces ?? []).map(dir => join(dir, "package.json")),
    (scope.configs ?? []).map(file => resolve(file) + ".start"),
  ]) {
    const paths = await Promise.all(group.map(async file => join(await realpath(dirname(file)), basename(file))));
    for (const file of paths.sort()) keys.add(process.platform === "win32" ? file.toLowerCase() : file);
  }
  const locks: Awaited<ReturnType<typeof lockStore>>[] = [];
  try {
    for (const key of keys) locks.push(await lockStore(key));
    return await run();
  } finally {
    await Promise.all(locks.reverse().map(lock => lock.unlock()));
  }
}

// 只接受受保护、已存在的规范目录；同一设备才能把旧文件原子移入私有日志。
export async function directoryIdentity(dir: string) {
  const info = await lstat(dir, { bigint: true });
  if (resolve(dir) !== dir || await realpath(dir) !== dir || !info.isDirectory()
    || Number(info.uid) !== process.getuid?.() || (info.mode & 0o022n)) {
    throw new Error(dir + "：需要当前用户独占写入的普通目录绝对路径");
  }
  return { device: String(info.dev), key: [info.dev, info.ino, info.birthtimeNs, info.mode, info.gid].join(":") };
}

export async function syncDirectory(dir: string) {
  await using handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  await handle.sync();
}

export type Contents = { body: string; mode: number };
export type Image = Contents & { identity: string; change: string };

// 正文用 base64 无损保存。change 包括链接数和 ctime；移动或建硬链接会改变它。
export async function image(file: string, linked = false): Promise<Image | null> {
  const info = await regularFile(file);
  if (!info) return null;
  if ((!linked && info.nlink !== 1n) || Number(info.uid) !== process.getuid?.()
    || (info.mode & 0o7022n)) throw new Error(file + "：文件归属、链接数或权限不安全");
  await using handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const body = (await handle.readFile()).toString("base64");
  const current = await handle.stat({ bigint: true });
  const last = await regularFile(file);
  for (const item of [current, last]) {
    if (!item || item.ino !== info.ino || item.dev !== info.dev || item.ctimeNs !== info.ctimeNs) {
      throw new Error(file + "：读取期间文件已变化");
    }
  }
  return {
    body, mode: Number(info.mode & 0o777n),
    identity: [info.dev, info.ino, info.birthtimeNs, info.mtimeNs, info.gid].join(":"),
    change: [info.ctimeNs, info.nlink].join(":"),
  };
}

export function sameImage(a: Image | null, b: Image | null, moved = false) {
  return a === b || !!a && !!b && a.identity === b.identity && a.body === b.body
    && a.mode === b.mode && (moved || a.change === b.change);
}

export async function stage(file: string, data: Contents) {
  await using handle = await open(file, "wx", 0o600);
  await handle.writeFile(Buffer.from(data.body, "base64"));
  await handle.chmod(data.mode);
  await handle.sync();
  const result = await image(file);
  if (!result || result.body !== data.body || result.mode !== data.mode) throw new Error(file + "：暂存复核失败");
  return result;
}

// 元数据只在持有对应目录的互斥且隔离外部写入时替换。
export async function publishText(file: string, text: string) {
  const temp = join(dirname(file), "." + randomUUID() + ".tmp");
  await stage(temp, { body: Buffer.from(text).toString("base64"), mode: 0o600 });
  await rename(temp, file);
  await syncDirectory(dirname(file));
}

// link 成功而 unlink 尚未执行就退出：只解除同一对象的暂存名，不碰目标名。
export async function finishIntroduction(staged: string, file: string, expected: Image) {
  const temp = await image(staged, true);
  if (!temp || !sameImage(temp, expected, true) || !temp.change.endsWith(":2")
    || !sameImage(await image(file, true), temp)) throw new Error(file + "：不能核实中断的发布");
  await unlink(staged);
  await syncDirectory(dirname(staged));
}

// 留下实际取走的对象作为凭据；发布不覆盖并发占位者。调用方另须保证外部访问已隔离。
export async function withdraw(file: string, saved: string, expected: Image) {
  if (await regularFile(saved) || !sameImage(await image(file), expected)) {
    throw new Error(file + "：撤出前文件变化");
  }
  await rename(file, saved);
  await syncDirectory(dirname(saved));
  await syncDirectory(dirname(file));
  if (!sameImage(await image(saved), expected, true)) throw new Error(file + "：撤出对象不符，保留现场");
}

export async function introduce(staged: string, file: string, expected: Image) {
  if (!sameImage(await image(staged), expected)) throw new Error(staged + "：暂存对象变化");
  await link(staged, file);
  await syncDirectory(dirname(file));
  await unlink(staged);
  await syncDirectory(dirname(staged));
  const result = await image(file);
  if (!sameImage(result, expected, true)) throw new Error(file + "：发布对象不符");
  return result;
}
