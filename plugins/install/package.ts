import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { absent, regularFile } from "@just-run/paths";
import { parseJson, parseRequest, readJson } from "@just-run/dsl/document";
import type { Pins } from "@just-run/sources/release";
import { address, sameLocation } from "@just-run/paths/location";
import { isPackageRef, registryName } from "@just-run/sources/references";
import type { manifestState } from "./state.ts";
import { readAll } from "@just-run/declarations/manifest";
import { checkName, object } from "@just-run/contracts";
import { packageName } from "@just-run/sources/package-name";
import { packageDependencies } from "@just-run/sources/packages";
import type { withPnpm } from "@just-run/pnpm";

type State = Awaited<ReturnType<typeof manifestState>>;
type Pnpm = Parameters<typeof withPnpm>[0];
type Change = { name: string; previousVersion?: string; version?: string; alias?: string };
type Plan = { input: Pnpm; apply(): Promise<Change[]> };

async function installedVersion(directory: string, name: string) {
  const file = join(directory, "node_modules", name, "package.json");
  if (!await regularFile(file)) return;
  const doc = await readJson(file);
  if (object(doc) && typeof doc.version === "string") return doc.version;
}

function available(state: State, old: Pins, alias: string) {
  checkName(alias, "plugins." + alias);
  if (Object.hasOwn(state.plugins, alias) || Object.hasOwn(old, alias)) {
    throw new Error("plugins." + alias + "：已有其他来源，请更换别名或先移除原绑定");
  }
  return alias;
}

// 在 pnpm 写入前确认压缩包归属。只读标准包根下的清单到 stdout，不解压到文件系统。
async function archivePackage(path: string) {
  const windows = process.platform === "win32";
  const tar = windows ? join(process.env.SystemRoot ?? "", "System32", "tar.exe") : "/usr/bin/tar";
  if (!isAbsolute(tar)) throw new Error(path + "：无法定位系统 tar");
  async function read(member?: string) {
    const args = member ? ["-xOzf", path, "package/" + member] : ["-tzf", path];
    try {
      const { stdout } = await promisify(execFile)(tar, args, {
        windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024,
        env: windows ? { SystemRoot: process.env.SystemRoot } : { PATH: "/usr/bin:/bin" },
      });
      return stdout;
    } catch {
      // execFile 的异常可能包含整个清单或 tar 的原始输出。
      throw new Error("系统 tar 无法读取" + (member ? " package/" + member : "文件列表"));
    }
  }
  try {
    const files = (await read()).split(/\r?\n/).filter(Boolean);
    const manifests = files.filter(file => /^package\/(?:package\.json|jr\.yaml)$/i.test(file));
    const jr = manifests.includes("package/jr.yaml");
    if (files.some(file => !file.startsWith("package/") || /\\|\/\/|\/\.\.?(\/|$)/.test(file))
      || !manifests.includes("package/package.json") || manifests.length !== (jr ? 2 : 1)) {
      throw new Error("压缩包清单路径不唯一或不规范");
    }
    const pkg = parseJson(await read("package.json"));
    const name = packageName(object(pkg) && pkg.name, "package.json name");
    if (jr && !object(parseRequest(await read("jr.yaml"), "yaml"))) throw new Error("jr.yaml 需要对象");
    return { name, jr };
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "请检查系统 tar";
    throw new Error(path + "：无法确认压缩包归属，请检查 package/package.json 和 package/jr.yaml：" + reason, { cause });
  }
}

async function addition(file: string, target: string, state: State, old: Pins) {
  const name = /^((?:@[\w.-]+\/)?[\w][\w.-]*)(?:@[^\\/:]+)?$/.exec(target)?.[1];
  if (name && !/\.(tgz|tar\.gz)$/i.test(target)) {
    return { name: packageName(name, "add"), target, jr: undefined };
  }
  if (!isAbsolute(target) && (/^[a-z][\w+.-]*:/i.test(target) || target.startsWith("-"))) {
    throw new Error("add 需要包名、受信目录或本地压缩包");
  }
  const path = resolve(target);
  const info = await stat(path).catch(absent);
  if (info?.isFile() && /\.(tgz|tar\.gz)$/i.test(path)) {
    return { ...await archivePackage(path), target: path };
  }
  if (!info?.isDirectory()) throw new Error(path + "：add 需要包名、受信目录或本地压缩包");
  if (sameLocation(path, dirname(file))) throw new Error(path + "：不能添加项目自身，请指定其他使用方");
  const pkg = join(path, "package.json");
  const manifest = join(path, "jr.yaml");
  if (await regularFile(pkg)) {
    const doc = await readJson(pkg);
    const name = packageName(object(doc) && doc.name, pkg + " name");
    return { name, target: path, jr: !!await regularFile(manifest) };
  }
  if (!await regularFile(manifest)) throw new Error(path + "：缺少 package.json 或 jr.yaml");
  const author = await readAll(manifest);
  if ("artifacts" in author.doc || "versions" in author.doc) throw new Error(manifest + "：发行描述请用 install 或 use");
  const existing = Object.values(state.refs).some(ref => typeof ref === "string" && sameLocation(address(file, ref), manifest));
  if (!existing) {
    const alias = available(state, old, registryName(author.name, manifest + " name"));
    state.change(alias, relative(dirname(file), manifest).split(sep).join("/"));
  }
}

// 全局互斥和包安装必须按同一别名判断是否会写入 pnpm 项目。
export function packageAlias(target: string) {
  const split = target.indexOf("@", 1);
  return split > 0 ? target.slice(0, split) : target;
}

// undefined 表示 JR 自行处理（含纯清单目录）。有目标时绝不把未绑定的 install 改成 pnpm add。
export async function planPackage(
  file: string, state: State, old: Pins, command: Pnpm["operation"] | "use",
  { target, source, latest, frozenLockfile }: { target?: string; source?: string; latest?: boolean; frozenLockfile?: boolean },
): Promise<Plan | undefined> {
  const directory = dirname(file);
  const aliases = new Map<string, string[]>();
  for (const [alias, ref] of Object.entries(state.refs)) {
    if (!isPackageRef(ref)) continue;
    if (Object.hasOwn(old, alias)) throw new Error(alias + "：package 与 jr.lock 的发行来源冲突，请先移除旧绑定或更换别名");
    const names = aliases.get(ref.package);
    if (names) names.push(alias);
    else aliases.set(ref.package, [alias]);
  }
  let name: string | undefined;
  let selectedAlias: string | undefined;
  let expectedManifest: boolean | undefined;
  if (command === "add" && target) {
    const input = await addition(file, target, state, old);
    if (!input) return;
    ({ name, target } = input);
    // 包名在安装前无法确认是否含 JR 入口，先排除别名冲突；本地普通库不占用别名。
    expectedManifest = input.jr;
    if (expectedManifest !== false) {
      selectedAlias = aliases.get(name)?.[0] ?? available(state, old, name.slice(name.lastIndexOf("/") + 1));
    }
  } else if (target) {
    const alias = command === "install" || command === "use" ? packageAlias(target) : target;
    const ref = state.refs[alias];
    if (!ref && Object.hasOwn(state.plugins, alias)) throw new Error(alias + "：已有同名模块，请更换别名");
    if (ref && isPackageRef(ref)) {
      if (source || command === "use") throw new Error(alias + "：package 由 pnpm 管理，不能指定 --source 或 use");
      if (alias !== target && !/^@[^@\\/:]+$/.test(target.slice(alias.length))) {
        throw new Error(alias + "：请指定包版本，添加目录或压缩包请用 add");
      }
      name = ref.package;
      selectedAlias = alias;
      target = name + target.slice(alias.length);
    } else {
      if (ref || command === "install" || command === "use") return;
      name = target;
    }
  } else if (!await regularFile(join(directory, "package.json"))) {
    if (aliases.size) throw new Error(file + "：package 绑定需要在 package.json 声明直接依赖");
    return;
  }
  if (command === "use") return;
  const before = await packageDependencies(directory);
  if (!target) {
    for (const [pkg, [alias]] of aliases) {
      if (!before.has(pkg)) {
        throw new Error(file + " plugins." + alias + "：package.json 未声明直接依赖 " + pkg + "，请先用 add 添加");
      }
    }
  }
  if (name && command !== "add" && !before.has(name)) {
    throw new Error(file + "：没有依赖 " + name + "，请核对 package.json 或使用 add");
  }
  if (command === "remove" && name) {
    const matches = aliases.get(name) ?? [];
    if (matches.length > 1) throw new Error(name + "：多个别名共用该包，请先核对 " + matches.join("、"));
    if (matches.length) state.change(matches[0]);
  }
  const previousVersions = new Map<string, string | undefined>();
  for (const key of name ? [name] : before.keys()) {
    previousVersions.set(key, before.has(key) ? await installedVersion(directory, key) : undefined);
  }
  return {
    input: { directory, operation: command, target, latest, frozenLockfile },
    async apply() {
      const after = await packageDependencies(directory);
      if (name && after.has(name) !== (command !== "remove")) throw new Error("pnpm 未按预期更改直接依赖 " + name);
      // 全量操作按原顺序比较，再追加新依赖；定向操作只核对目标包。
      if (!name) for (const key of after.keys()) {
        if (!before.has(key)) previousVersions.set(key, undefined);
      }
      const changes: Change[] = [];
      for (const [key, previousVersion] of previousVersions) {
        const version = after.has(key) ? await installedVersion(directory, key) : undefined;
        if (!name && version === previousVersion && before.get(key) === after.get(key)) continue;
        let alias = selectedAlias ?? aliases.get(key)?.[0];
        if (command === "add") {
          const manifest = join(directory, "node_modules", key, "jr.yaml");
          const present = !!await regularFile(manifest);
          if (expectedManifest !== undefined && expectedManifest !== present) {
            throw new Error(manifest + "：安装结果与本地包的 JR 清单不一致，请核对包来源");
          }
          if (present && alias) state.change(alias, { package: key });
          else alias = undefined;
        }
        changes.push({ name: key, previousVersion, version, alias });
      }
      return changes;
    },
  };
}
