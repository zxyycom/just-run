import { dirname, join } from "node:path";
import { absent } from "@just-run/paths";
import { document, exactVersion, type Pin } from "../install/release.ts";
import { address } from "@just-run/paths/location";
import { isPackageRef, type NamedProject, type ProjectRef } from "./references.ts";
import { readProjectDefinition } from "./manifest.ts";
import { findPackageProject, resolvePackageProject } from "../pnpm/package-project.ts";
import { cachedVersion, compatible, identity, localized, managementCommand, matches, materialize, readLock } from "../install/cache.ts";

export type ResolvedProject =
  | { file: string; doc: Awaited<ReturnType<typeof document>>; packageVersion?: string; pin?: never; origin?: never }
  | { file: string; pin: Pin; origin: string | NamedProject; doc?: never; packageVersion?: never };

// 普通调用和托管共用选版。托管摘要还需包含实际选中的逻辑源，即使声明省略了 source。
export async function findProjectSource(projectFile: string, alias: string, ref: ProjectRef, version?: string): Promise<ResolvedProject | undefined> {
  const pins = await readLock(join(dirname(projectFile), "jr.lock"));
  const pin = Object.hasOwn(pins, alias) ? pins[alias] : undefined;
  if (isPackageRef(ref)) {
    if (pin) throw new Error(alias + "：package 与 jr.lock 的发行来源冲突，请先移除旧绑定或更换别名");
    if (version !== undefined) throw new Error(alias + "：package 版本由 pnpm 管理，不能用 --version 临时选版");
    const selected = ref.optional ? await findPackageProject(projectFile, ref.package) : await resolvePackageProject(projectFile, ref.package);
    if (!selected) return undefined;
    return { ...selected, doc: await document(selected.file) };
  }
  if (version !== undefined && !exactVersion(version)) throw new Error(alias + "：需要精确版本：" + version);
  if (pin && !matches(pin, ref, projectFile)) {
    throw new Error(alias + "：来源已变化，请运行 " + managementCommand(projectFile, "update " + alias));
  }
  const location = typeof ref === "string" ? address(projectFile, ref) : undefined;
  // 本地作者清单可以直接使用，读取源码项目不依赖本机发行登记。项目锁仍然优先。
  if (!pin && location && !location.startsWith("https:")) {
    const local = await document(location).catch(absent);
    if (!local) throw new Error(alias + "：找不到本地清单 " + location + "，请检查目录或恢复原文件");
    if (!("artifacts" in local) && !("versions" in local)
      && (!version || (await readProjectDefinition(location, local)).version === version)) {
      return { file: location, doc: local };
    }
  }
  if (pin && !compatible(pin, ref)) throw new Error(alias + "：锁定版本不满足声明，请运行 " + managementCommand(projectFile, "install"));
  // 显式版本也需要本项目的来源授权，不能从本机或别的项目借锁。
  const alternate = pin && version !== undefined && pin.version !== version;
  const repair = managementCommand(projectFile, alternate ? "install " + alias + "@" + version : "install");
  const chosen = pin && (alternate
    ? await cachedVersion(pin.sourceName ? identity(pin) : address(projectFile, pin.source), version)
    : await localized(projectFile, pin));
  if (chosen) {
    if (chosen.name !== pin.name) {
      throw new Error(alias + "@" + chosen.version + "：发行项目名不符，锁定 " + pin.name + "，实际 " + chosen.name);
    }
    const origin = typeof ref === "string" ? ref : { project: chosen.name, source: chosen.sourceName };
    return { file: await materialize(chosen, { repair }), pin: chosen, origin };
  }
  const label = typeof ref === "string" ? location : ref.project;
  throw new Error(alias + (version ? "@" + version : "") + " (" + label + ") 未安装；请运行 " + repair);
}

// 显式选择缺席的可选包仍是错误；列表使用 findProjectSource 自行跳过。
export async function selectProject(projectFile: string, alias: string, ref: ProjectRef, version?: string) {
  const selected = await findProjectSource(projectFile, alias, ref, version);
  if (!selected) throw new Error(alias + "：可选依赖 " + (isPackageRef(ref) ? ref.package : "") + " 未安装");
  return selected;
}
