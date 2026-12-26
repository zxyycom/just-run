import { hash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { link, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { absent, checkDirectory, regularFile } from "@just-run/paths";
import { download, type Pin } from "./release.ts";
import { address } from "@just-run/paths/location";
import { home } from "./sources.ts";

function readonly(info: BigIntStats) {
  return (info.mode & 0o222n) === 0n;
}

// 只读硬链接也能被替换。每次仍检查路径并读取当前内容，只对逐字节相同的
// 制品复用本轮摘要。限制留存的字节和条目，超出预算照常计算 SHA-256。
export class ArtifactChecks {
  #checked = new Map<string, Buffer>();
  #remaining = 8 * 1024 * 1024;

  matches(data: Buffer, sha256: string) {
    const prior = this.#checked.get(sha256);
    if (prior?.equals(data)) return true;
    if (hash("sha256", data) !== sha256) return false;
    if (!prior && data.length <= this.#remaining && this.#checked.size < 256) {
      this.#checked.set(sha256, Buffer.from(data));
      this.#remaining -= data.length;
    }
    return true;
  }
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

export async function verifyArtifact(target: string, sha256: string, root: string, checks?: ArtifactChecks) {
  await checkDirectory(dirname(target), root);
  if (!await regularFile(target)) throw new Error(target + " 缺失");
  const data = await readFile(target);
  // 单文件点查没有下一项需要比对，不为摘要缓存复制文件。
  const matches = checks ? checks.matches(data, sha256) : hash("sha256", data) === sha256;
  if (!matches) throw new Error(target + " 摘要不符");
}

export async function materializeArtifact(
  target: string, { sha256, url }: Pin["artifacts"][string], source: string, install: boolean,
  checks = new ArtifactChecks(),
) {
  if (!install) return verifyArtifact(target, sha256, home(), checks);

  async function verified(file: string) {
    const data = await readFile(file);
    if (checks.matches(data, sha256)) return data;
  }

  await checkDirectory(dirname(target), home());
  const current = await regularFile(target);
  const origin = address(source, url);
  const store = join(home(), "artifacts", "sha256");
  await checkDirectory(store, home());
  const file = join(store, sha256);
  const saved = await regularFile(file);
  const shared = saved && current && saved.dev === current.dev && saved.ino === current.ino;
  const cached = saved && await verified(file);
  if (cached && readonly(saved)) {
    if (shared) return;
  } else {
    // 旧缓存和丢失的仓内目录项可以从本项目补回；只读硬链接不需要重写。
    const local = !cached && current && !shared && await verified(target);
    if (local && readonly(current)) return publish(file, saved, target);
    let bytes = cached || local;
    if (!bytes) {
      bytes = await download(origin);
      if (!checks.matches(bytes, sha256)) throw new Error(target + " SHA-256 摘要不符");
    }
    await publish(file, saved, bytes);
  }
  await publish(target, current, file);
}
