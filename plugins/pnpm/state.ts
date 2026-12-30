import { constants } from "node:fs";
import { cp, lstat, mkdtemp, readlink, rename, rm, stat, symlink, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { absent } from "@just-run/paths";
import { readText, replace } from "@just-run/paths/text";
import { parseAllDocuments } from "yaml";
import { packageLocation, pnpmVersion } from "./workspace.ts";

export { packageLocation, pnpmVersion };

// Windows 的 cp 会按备份位置解析相对链接来猜类型，目标暂不可见时把目录链接建成文件链接。
// 在原位置判断类型，保留相对目标；pnpm 在不支持符号链接时使用绝对路径的 junction。
async function copyWindowsLink(source: string, destination: string) {
  if (!(await lstat(source)).isSymbolicLink()) return true;
  const target = await readlink(source);
  const directory = (await stat(source).catch(absent))?.isDirectory() ?? true;
  await symlink(target, destination, directory ? (isAbsolute(target) ? "junction" : "dir") : "file");
  return false;
}

export async function withPnpmState<T>(
  location: Awaited<ReturnType<typeof packageLocation>>, frozen: boolean, run: () => Promise<string>, apply: () => Promise<T>,
): Promise<T> {
  const lock = join(location.root, "pnpm-lock.yaml");
  const previous = await readText(lock);
  if (previous === undefined) {
    if (frozen) throw new Error(lock + "：冻结安装前需要已有锁文件");
  } else {
    const docs = parseAllDocuments(previous);
    if (docs.length !== 1 || docs[0].errors.length || docs[0].get("lockfileVersion") !== "9.0") {
      throw new Error(lock + "：需要与 pnpm " + pnpmVersion + " 兼容、无冲突的锁文件");
    }
  }
  const files = new Map<string, string | undefined>([[lock, previous]]);

  // 回滚不能假定旧压缩包仍在或能联网重装。只备份目标和共享模块，不跟随源码链接。
  const backup = await mkdtemp(join(location.root, ".jr-pnpm-"));
  const modules = new Map<string, string>();
  let keep = false;
  try {
    for (const dir of location.dirs) {
      const path = join(dir, "node_modules");
      const saved = join(backup, String(modules.size), "node_modules");
      const stat = await lstat(path).catch(absent);
      if (stat) {
        if (!stat.isDirectory()) throw new Error(path + "：需要普通目录");
        for (const name of [".pnpm", ".bin", ".modules.yaml"]) {
          if ((await lstat(join(path, name)).catch(absent))?.isSymbolicLink()) {
            throw new Error(join(path, name) + "：pnpm 内部路径不能重定向");
          }
        }
        await cp(path, saved, {
          recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
          filter: process.platform === "win32" ? copyWindowsLink : undefined,
        });
      }
      modules.set(path, saved);
    }
    // 只在持锁期间取快照。预检或复制期间有改动时，直接退出，不进入回滚。
    for (const [file, checked] of location.checked) {
      const text = await readText(file);
      if (text !== checked) throw new Error(file + "：准备期间已被修改，请重试");
      if (file !== join(location.root, "package.json") || location.directory === location.root) files.set(file, text);
    }
    if (await readText(lock) !== previous) throw new Error(lock + "：准备期间已被修改，请重试");
    const installed = new Map<string, string | undefined>();
    try {
      await run();
      for (const file of files.keys()) installed.set(file, await readText(file));
      if (frozen && installed.get(lock) !== previous) throw new Error(lock + "：冻结安装不得改写锁文件");
      return await apply();
    } catch (cause) {
      // 一处被占用或被替换不能阻止其他清单、锁和已激活模块的恢复。
      const errors = new Map<string, unknown>();
      for (const [file, text] of files) {
        try {
          const current = await readText(file);
          if (current === text) continue;
          // 编辑器不参与 JR 互斥。接入期间被用户改过的文件不再归本次回滚覆盖。
          if (installed.has(file) && current !== installed.get(file)) {
            console.warn(file + "：接入期间另有修改，已保留，请核对依赖与锁文件");
            continue;
          }
          if (text === undefined) await unlink(file);
          else await replace(file, text);
        } catch (error) { errors.set(file, error); }
      }
      for (const [path, saved] of modules) {
        try {
          if (await lstat(path).catch(absent)) await rename(path, dirname(saved) + "-changed");
          if (await lstat(saved).catch(absent)) await rename(saved, path);
        } catch (error) { errors.set(path, error); }
      }
      if (errors.size) {
        keep = true;
        throw new AggregateError([cause, ...errors.values()],
          [...errors.keys()].join("、") + "：pnpm 恢复失败，请核对备份 " + backup, { cause });
      }
      throw cause;
    }
  } finally {
    if (!keep) await rm(backup, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("请手动清理 pnpm 临时备份：" + backup);
    });
  }
}
