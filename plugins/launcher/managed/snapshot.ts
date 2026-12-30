import { hash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { absent } from "@just-run/paths";
import { fingerprint } from "./model.ts";

// 选择器和安装核验各自解释文件。这里另存路径身份与原文摘要，防止内容等价的替换复用旧确认。
async function identity(path: string, directory: boolean) {
  const info = await lstat(path, { bigint: true }).catch(absent);
  if (!info) return;
  const { dev, ino, mode, ctimeNs, mtimeNs, size } = info;
  if (directory ? !info.isDirectory() : !info.isFile()) throw new Error(path + "：预检需要普通" + (directory ? "目录" : "文件"));
  // 不因无关的临时文件使父目录失效；关心成员的目录另存有序名单。
  return [dev, ino, mode, ...(directory ? [] : [ctimeNs, mtimeNs, size])].join(":");
}

export function createSnapshot() {
  const listings = new Map<string, string[]>();
  const checks = new Map<string, { value: string | undefined; read: () => Promise<string | undefined> }>();

  async function watch(key: string, read: () => Promise<string | undefined>) {
    const seen = checks.get(key);
    if (seen) return seen.value;
    const value = await read();
    checks.set(key, { value, read });
    return value;
  }

  async function file(path: string) {
    return watch(path, async () => {
      const before = await identity(path, false);
      if (!before) return;
      const digest = hash("sha256", await readFile(path));
      if (before !== await identity(path, false)) throw new Error(path + "：读取期间文件变化，请重新预检");
      return before + ":" + digest;
    });
  }

  async function directory(path: string) {
    return watch(path, () => identity(path, true));
  }

  async function members(path: string) {
    const seen = listings.get(path);
    if (seen) return seen;
    if (!await directory(path)) return [];
    const names = (await readdir(path)).sort();
    listings.set(path, names);
    checks.set(path + "/*", { value: fingerprint(names), read: async () => fingerprint((await readdir(path)).sort()) });
    return names;
  }

  async function canonical(path: string) {
    return watch("realpath:" + path, async () => (await realpath(path).catch(absent)) || undefined);
  }

  async function finish() {
    const evidence = [];
    for (const [path, { value, read }] of [...checks].reverse()) {
      if (value !== await read()) throw new Error(path + "：预检期间发生变化，请重新预检");
      evidence.push([path, value]);
    }
    return fingerprint(evidence);
  }

  return { watch, file, directory, members, canonical, finish };
}

export type Snapshot = ReturnType<typeof createSnapshot>;
