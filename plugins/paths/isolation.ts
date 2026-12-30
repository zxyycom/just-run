import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { absent, regularFile } from "./index.ts";

export const pendingFile = ".jr-switch-pending";
export const revisionFile = ".jr-switch-revision";

async function ready(dir: string) {
  if (await lstat(join(dir, pendingFile)).catch(absent)) {
    throw new Error(dir + "：切换未完成，请从受信部署的 jr-admin status 核查");
  }
}

// 不取锁、不创建缺失的 Home。跨进程交接时传原修订，不能由接收方重取基线。
export async function readRevision(dir: string) {
  await ready(dir);
  const file = join(dir, revisionFile);
  const exists = await regularFile(file);
  const revision = exists ? await readFile(file, "utf8") : "";
  if (exists && !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(revision)) throw new Error(file + "：修订损坏");
  await ready(dir);
  return revision;
}

export async function checkRevision(dir: string, expected: string) {
  if (await readRevision(dir) !== expected) throw new Error(dir + "：读取期间修订变化，请重试");
}

export async function readConsistent<T>(dir: string, read: () => Promise<T>, expected?: string) {
  const revision = await readRevision(dir);
  if (expected !== undefined && expected !== revision) throw new Error(dir + "：交接前后修订不符，请重新分派");
  const value = await read();
  await checkRevision(dir, revision);
  return value;
}
