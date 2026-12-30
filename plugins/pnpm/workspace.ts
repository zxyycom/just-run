import { readdir, realpath } from "node:fs/promises";
import { dirname, join, matchesGlob, relative, sep } from "node:path";
import { object } from "@just-run/contracts/values";
import { readText } from "@just-run/paths/text";
import { satisfies } from "semver";
import { parse } from "yaml";

export function memberKey(root: string, directory: string) {
  return relative(root, directory).split(sep).join("/") || ".";
}

export const pnpmVersion = "11.9.0";

function compatible(range: unknown) {
  return range === undefined || (typeof range === "string" && satisfies(pnpmVersion, range));
}

export function packageManifest(file: string, text: string) {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(file + "：需要有效的 JSON 包清单");
  }
  if (!object(data)) throw new Error(file + "：需要 Node 包清单对象");
  return data;
}

function checkManager(file: string, data: Record<string, unknown>, workspace: boolean) {
  const dev = object(data.devEngines) ? data.devEngines.packageManager : undefined;
  const range = object(data.engines) ? data.engines.pnpm : undefined;
  if ((data.packageManager !== undefined && (typeof data.packageManager !== "string"
    || data.packageManager.split("+")[0] !== "pnpm@" + pnpmVersion)) || !compatible(range)
    || (dev !== undefined && (!object(dev) || dev.name !== "pnpm" || !compatible(dev.version)))) {
    throw new Error(file + "：请核对 packageManager、devEngines 和 engines，仅支持 pnpm " + pnpmVersion);
  }
  if (!workspace && data.workspaces) throw new Error(file + "：请用 pnpm-workspace.yaml 明确工作区范围");
}

function includesMember(file: string, patterns: unknown, member: string) {
  const invalid = new Error(file + "：无法确认上级工作区归属，请检查成员匹配规则");
  if (!Array.isArray(patterns)) throw invalid;
  let included = false;
  for (const raw of patterns) {
    if (typeof raw !== "string" || !raw || raw.includes("$")) throw invalid;
    const exclude = raw.startsWith("!") && !raw.startsWith("!(");
    const pattern = (exclude ? raw.slice(1) : raw).replaceAll("\\", "/").replace(/^\.?\/+|\/+$/g, "");
    if (matchesGlob(member, pattern)
      || (process.platform === "win32" && matchesGlob(member.toLowerCase(), pattern.toLowerCase()))) {
      // pnpm 从匹配集合排除成员，后面的包含规则不能把它重新加回。
      if (exclude) return false;
      included = true;
    }
  }
  return included;
}

// npm / Yarn 的成员本身往往没有锁或 packageManager。只检查声明覆盖目标的上级项目。
async function checkParentWorkspace(dir: string, directory: string) {
  const file = join(dir, "package.json");
  const text = await readText(file);
  if (text === undefined) return;
  const pkg = packageManifest(file, text);
  if (pkg.workspaces === undefined) return;
  const patterns = object(pkg.workspaces) ? pkg.workspaces.packages : pkg.workspaces;
  if (includesMember(file, patterns, memberKey(dir, directory))) {
    throw new Error(file + "：目标属于上级工作区，请先统一包管理器和工作区声明");
  }
}

// 读写都要能确认使用哪份锁。只有写入方还需确保所有副作用都在备份范围内。
function checkSettings(file: string, config: unknown, writing: boolean) {
  if (!object(config)) throw new Error(file + "：需要 pnpm 配置对象");
  const unsupported = [
    "dir", "workspaceDir", "rootProjectManifestDir", "lockfileDir", "mergeGitBranchLockfilesBranchPattern",
    "configDependencies",
  ];
  const enabled = ["global", "ignoreWorkspace", "gitBranchLockfile", "mergeGitBranchLockfiles"];
  const disabled = ["sharedWorkspaceLockfile", "lockfile"];
  if (writing) {
    unsupported.push("bin", "modulesDir", "virtualStoreDir", "filter", "filterProd", "saveCatalogName", "pnprServer");
    enabled.push("recursive", "workspaceRoot", "legacyDirFiltering", "enableGlobalVirtualStore", "virtualStoreOnly", "lockfileOnly");
    disabled.push("save", "enableModulesDir");
  }
  const conflict = unsupported.find(key => key in config)
    ?? enabled.find(key => config[key] && config[key] !== "false")
    ?? disabled.find(key => key in config && config[key] !== true && config[key] !== "true")
    ?? (writing && "nodeLinker" in config && config.nodeLinker !== "isolated" ? "nodeLinker" : undefined)
    ?? (Object.keys(config).some(key => key.includes("$")) ? "动态配置键" : undefined);
  const scope = writing ? "保证 pnpm 写入范围" : "确认 pnpm 锁文件归属";
  if (conflict) throw new Error(file + "：无法" + scope + "，请检查 " + conflict);
}

type Project = { directory: string; text: string; data: Record<string, unknown> };

export async function packageLocation(input: string | Project) {
  const writing = typeof input === "string";
  const directory = writing ? await realpath(input) : input.directory;
  const settings: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value && /^pnpm_config_/i.test(name)) {
      settings[name.slice(12).toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = value;
    }
  }
  checkSettings(directory + " PNPM_CONFIG", settings, writing);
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
      checkSettings(file, config ?? {}, writing);
      if (!writing && dir !== directory
        && (!object(config) || !includesMember(file, config.packages, memberKey(dir, directory)))) {
        throw new Error(file + "：请核对 packages，目标不属于工作区成员 " + memberKey(dir, directory));
      }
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
    const current = !writing && dir === directory ? input : undefined;
    const text = current?.text ?? await readText(file);
    checked.set(file, text);
    if (text !== undefined) checkManager(file, current?.data ?? packageManifest(file, text), workspace);
    const conflict = (await readdir(dir)).find(name =>
      ["npm-shrinkwrap.json", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb",
        "package.yaml", "package.json5", "pnpm-lock.yml"].includes(name)
      || (dir !== root && name === "pnpm-lock.yaml") || /^pnpm-lock\..+\.yaml$/.test(name));
    if (conflict) throw new Error(join(dir, conflict) + "：请先解决包管理器、工作区或锁文件冲突");
  }
  return { directory, root, workspace, dirs, checked };
}
