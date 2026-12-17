import { hash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { link, lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { address, download, type Pin } from "./install-release.ts";
import { absent, home } from "./install-sources.ts";

// 根目录本身返回空串；跨盘或越界返回 undefined。
export function relativeWithin(root: string, file: string) {
  const path = relative(root, file);
  if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)) return path;
}

// 从调用者指定的根逐层检查，缓存、制品仓和 bin 默认从 JR_HOME 开始。
export async function checkDirectory(dir: string, root = home()) {
  const path = relativeWithin(root, dir);
  if (path === undefined) throw new Error(dir + "：超出目录 " + root);
  let current = root;
  for (const part of path ? ["", ...path.split(sep)] : [""]) {
    current = join(current, part);
    const info = await lstat(current).catch(absent);
    if (!info) break;
    if (!info.isDirectory()) throw new Error(current + "：需要普通目录");
  }
}

export async function regularFile(file: string) {
  const info = await lstat(file, { bigint: true }).catch(absent);
  if (!info) return;
  if (!info.isFile()) throw new Error(file + "：需要普通文件");
  return info;
}

function readonly(info: BigIntStats) {
  return (info.mode & 0o222n) === 0n;
}

async function verified(file: string, sha256: string) {
  const data = await readFile(file);
  if (hash("sha256", data) === sha256) return data;
}

// 永不原地写或 chmod 已有文件：旧版本、其他项目甚至外部文件可能共享它的 inode。
async function publish(file: string, old: BigIntStats | undefined, data: Buffer | string) {
  await mkdir(dirname(file), { recursive: true });
  if (!old && typeof data === "string") return link(data, file);
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    if (typeof data === "string") await link(data, tmp);
    else await writeFile(tmp, data, { flag: "wx", mode: 0o400, flush: true });
    if (!old) return await link(tmp, file);
    if (process.platform !== "win32" || !readonly(old)) return await rename(tmp, file);

    // Windows 禁止直接覆盖只读文件。先移走旧目录项，换入失败时原样恢复。
    const backup = tmp + ".old";
    await rename(file, backup);
    try {
      await link(tmp, file);
    } catch (cause) {
      try {
        // 如果已有其他写入者占用了目标，保留备份，不覆盖对方的文件。
        await link(backup, file);
        await unlink(backup);
      } catch (rollback) {
        throw new AggregateError([cause, rollback], file + "：制品替换失败，请核对备份 " + backup, { cause });
      }
      throw cause;
    }
    await unlink(backup);
  } finally {
    await unlink(tmp).catch(absent);
  }
}

export async function materializeArtifact(
  target: string, { sha256, url }: Pin["artifacts"][string], source: string, install: boolean,
) {
  await checkDirectory(dirname(target));
  const current = await regularFile(target);
  if (!install) {
    if (!current) throw new Error(target + " 缺失");
    if (!await verified(target, sha256)) throw new Error(target + " 摘要不符");
    return;
  }

  const origin = address(source, url);
  const store = join(home(), "artifacts", "sha256");
  await checkDirectory(store);
  const file = join(store, sha256);
  const saved = await regularFile(file);
  const shared = saved && current && saved.dev === current.dev && saved.ino === current.ino;
  const cached = saved && await verified(file, sha256);
  if (cached && readonly(saved)) {
    if (shared) return;
  } else {
    // 旧缓存和丢失的仓内目录项可以从本项目补回；只读硬链接不需要重写。
    const local = !cached && current && !shared && await verified(target, sha256);
    if (local && readonly(current)) return publish(file, saved, target);
    let bytes = cached || local;
    if (!bytes) {
      bytes = await download(origin);
      if (hash("sha256", bytes) !== sha256) throw new Error(target + " SHA-256 摘要不符");
    }
    await publish(file, saved, bytes);
  }
  await publish(target, current, file);
}
