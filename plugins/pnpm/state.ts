import { constants } from "node:fs";
import { cp, lstat, mkdtemp, readdir, readlink, realpath, rename, rm, stat, symlink, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, matchesGlob, relative } from "node:path";
import { absent } from "@just-run/paths";
import { satisfies } from "semver";
import { parse, parseAllDocuments } from "yaml";
import { readText, replace } from "@just-run/paths/text";
import { object } from "@just-run/contracts/values";

export const pnpmVersion = "11.9.0";

function compatible(range: unknown) {
  return range === undefined || (typeof range === "string" && satisfies(pnpmVersion, range));
}

function packageManifest(file: string, text: string) {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(file + "：需要有效的 JSON 包清单");
  }
  if (!object(data)) throw new Error(file + "：需要 Node 包清单对象");
  return data;
}

function checkManager(file: string, text: string, workspace: boolean) {
  const data = packageManifest(file, text);
  const dev = object(data.devEngines) ? data.devEngines.packageManager : undefined;
  const range = object(data.engines) ? data.engines.pnpm : undefined;
  if ((data.packageManager !== undefined && (typeof data.packageManager !== "string"
    || data.packageManager.split("+")[0] !== "pnpm@" + pnpmVersion)) || !compatible(range)
    || (dev !== undefined && (!object(dev) || dev.name !== "pnpm" || !compatible(dev.version)))) {
    throw new Error(file + "：请核对 packageManager、devEngines 和 engines，仅支持 pnpm " + pnpmVersion);
  }
  if (!workspace && data.workspaces) throw new Error(file + "：请用 pnpm-workspace.yaml 明确工作区范围");
}

// npm / Yarn 的成员本身往往没有锁或 packageManager。只检查声明覆盖目标的上级项目。
async function checkParentWorkspace(dir: string, directory: string) {
  const file = join(dir, "package.json");
  const text = await readText(file);
  if (text === undefined) return;
  const pkg = packageManifest(file, text);
  if (pkg.workspaces === undefined) return;
  const invalid = new Error(file + "：无法确认上级工作区归属，请检查 workspaces");
  const patterns = object(pkg.workspaces) ? pkg.workspaces.packages : pkg.workspaces;
  if (!Array.isArray(patterns)) throw invalid;
  const member = relative(dir, directory);
  let included = false;
  for (const raw of patterns) {
    if (typeof raw !== "string" || !raw || raw.includes("$")) throw invalid;
    const exclude = raw.startsWith("!") && !raw.startsWith("!(");
    const pattern = (exclude ? raw.slice(1) : raw).replaceAll("\\", "/").replace(/^\.?\/+|\/+$/g, "");
    if (matchesGlob(member, pattern)
      || (process.platform === "win32" && matchesGlob(member.toLowerCase(), pattern.toLowerCase()))) included = !exclude;
  }
  if (included) throw new Error(file + "：目标属于上级工作区，请先统一包管理器和工作区声明");
}

// 只支持默认的共享锁和项目内隔离式 node_modules。配置依赖会在命令和钩子之前安装。
function checkSettings(file: string, config: unknown) {
  if (!object(config)) throw new Error(file + "：需要 pnpm 配置对象");
  const unsupported = [
    "configDependencies", "dir", "workspaceDir", "rootProjectManifestDir", "bin", "modulesDir", "virtualStoreDir",
    "lockfileDir", "mergeGitBranchLockfilesBranchPattern", "filter", "filterProd", "saveCatalogName", "pnprServer",
  ].find(key => key in config);
  const enabled = [
    "global", "recursive", "workspaceRoot", "legacyDirFiltering", "ignoreWorkspace", "enableGlobalVirtualStore",
    "virtualStoreOnly", "gitBranchLockfile", "mergeGitBranchLockfiles", "lockfileOnly",
  ].find(key => config[key] && config[key] !== "false");
  const disabled = ["sharedWorkspaceLockfile", "lockfile", "save", "enableModulesDir"]
    .find(key => key in config && config[key] !== true && config[key] !== "true");
  const linker = "nodeLinker" in config && config.nodeLinker !== "isolated" ? "nodeLinker" : undefined;
  const dynamic = Object.keys(config).some(key => key.includes("$")) ? "动态配置键" : undefined;
  const conflict = unsupported ?? enabled ?? disabled ?? linker ?? dynamic;
  if (conflict) throw new Error(file + "：无法保证 pnpm 写入范围，请检查 " + conflict);
}

export async function packageLocation(path: string) {
  const directory = await realpath(path);
  const settings: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value && /^pnpm_config_/i.test(name)) {
      settings[name.slice(12).toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = value;
    }
  }
  checkSettings(directory + " PNPM_CONFIG", settings);
  let root = directory;
  let workspaceText: string | undefined;
  for (let dir = directory; ; dir = dirname(dir)) {
    const file = join(dir, "pnpm-workspace.yaml");
    const text = workspaceText === undefined ? await readText(file) : undefined;
    if (text !== undefined) {
      let config: unknown;
      try {
        config = parse(text, { merge: true, logLevel: "error" });
      } catch {
        throw new Error(file + "：请检查 pnpm 工作区 YAML");
      }
      checkSettings(file, config ?? {});
      workspaceText = text;
      root = dir;
    } else if (dir !== directory) {
      await checkParentWorkspace(dir, directory);
    }
    if (dirname(dir) === dir) break;
  }
  const workspace = workspaceText !== undefined;
  const checked = new Map<string, string | undefined>([[join(root, "pnpm-workspace.yaml"), workspaceText]]);
  const dirs = root === directory ? [directory] : [directory, root];
  for (const dir of dirs) {
    const file = join(dir, "package.json");
    const text = await readText(file);
    checked.set(file, text);
    if (text !== undefined) checkManager(file, text, workspace);
    const conflict = (await readdir(dir)).find(name =>
      ["npm-shrinkwrap.json", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb",
        "package.yaml", "package.json5", "pnpm-lock.yml"].includes(name)
      || (dir !== root && name === "pnpm-lock.yaml") || /^pnpm-lock\..+\.yaml$/.test(name));
    if (conflict) throw new Error(join(dir, conflict) + "：请先解决包管理器、工作区或锁文件冲突");
  }
  return { directory, root, workspace, dirs, checked };
}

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
