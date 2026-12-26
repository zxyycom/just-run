import { dirname, join } from "node:path";
import { absent } from "@just-run/paths";
import { contractFiles, document, exactVersion, manifestLocation, type Pin, type Pins } from "./release.ts";
import { address } from "@just-run/paths/location";
import { isPackageRef, type ReleaseRef, type DependencyRef } from "./references.ts";
import { expandFields } from "@just-run/dsl";
import { findPackageManifest, resolvePackageManifest } from "./packages.ts";
import { materializeArtifact } from "./artifact-store.ts";
import { cachedVersion, compatible, identity, localized, managementCommand, matches, materialize, readLock } from "./cache.ts";

export type ResolvedDependency =
  | { file: string; doc: Awaited<ReturnType<typeof document>>; packageVersion?: string; pin?: never; origin?: never }
  | { file: string; pin: Pin; origin: string | ReleaseRef; doc?: never; packageVersion?: never };

// 普通调用和托管共用选版。托管摘要还需包含实际选中的逻辑源，即使声明省略了 source。
export async function findDependencySource(
  consumerManifest: string, alias: string, ref: DependencyRef, version?: string, mode?: "browse",
): Promise<ResolvedDependency | undefined> {
  const pins = await readLock(join(dirname(consumerManifest), "jr.lock"), mode);
  return resolveDependency(consumerManifest, pins, alias, ref, version, mode);
}

// 一轮浏览只读一次使用方的锁，仍按声明顺序逐个核对来源和缓存。
export async function* browseDependencies(consumerManifest: string, refs: Record<string, DependencyRef>) {
  const aliases = Object.keys(refs);
  if (!aliases.length) return;
  const pins = await readLock(join(dirname(consumerManifest), "jr.lock"), "browse");
  for (const alias of aliases) {
    const source = await resolveDependency(consumerManifest, pins, alias, refs[alias], undefined, "browse");
    if (source) yield { alias, source };
  }
}

async function resolveDependency(
  consumerManifest: string, pins: Pins, alias: string, ref: DependencyRef, version?: string, mode?: "browse",
): Promise<ResolvedDependency | undefined> {
  const pin = Object.hasOwn(pins, alias) ? pins[alias] : undefined;
  if (isPackageRef(ref)) {
    if (pin) throw new Error(alias + "：package 与 jr.lock 的发行来源冲突，请先移除旧绑定或更换别名");
    if (version !== undefined) throw new Error(alias + "：package 版本由 pnpm 管理，不能用 --version 临时选版");
    const selected = ref.optional ? await findPackageManifest(consumerManifest, ref.package) : await resolvePackageManifest(consumerManifest, ref.package);
    if (!selected) return undefined;
    return { ...selected, doc: await document(selected.file) };
  }
  if (version !== undefined && !exactVersion(version)) throw new Error(alias + "：需要精确版本：" + version);
  if (pin && !matches(pin, ref, consumerManifest)) {
    throw new Error(alias + "：来源已变化，请运行 " + managementCommand(consumerManifest, "update " + alias));
  }
  const location = typeof ref === "string" ? address(consumerManifest, ref) : undefined;
  // 本地作者清单可以直接使用，读取源码项目不依赖本机发行登记。项目锁仍然优先。
  if (!pin && location && !location.startsWith("https:")) {
    const local = await document(location).catch(absent);
    if (!local) throw new Error(alias + "：找不到本地清单 " + location + "，请检查目录或恢复原文件");
    if (!("artifacts" in local) && !("versions" in local)
      && (!version || (expandFields(local, location, ["version"]).version ?? "local") === version)) {
      return { file: location, doc: local };
    }
  }
  if (pin && !compatible(pin, ref)) throw new Error(alias + "：锁定版本不满足声明，请运行 " + managementCommand(consumerManifest, "install"));
  // 显式版本也需要本项目的来源授权，不能从本机或别的项目借锁。
  const alternate = pin && version !== undefined && pin.version !== version;
  const repair = managementCommand(consumerManifest, alternate ? "install " + alias + "@" + version : "install");
  const chosen = pin && (alternate
    ? await cachedVersion(pin.sourceName ? identity(pin) : address(consumerManifest, pin.source), version, mode)
    : await localized(consumerManifest, pin));
  if (chosen) {
    if (chosen.name !== pin.name) {
      throw new Error(alias + "@" + chosen.version + "：发行项目名不符，锁定 " + pin.name + "，实际 " + chosen.name);
    }
    const origin = typeof ref === "string" ? ref : { release: chosen.name, source: chosen.sourceName };
    return { file: await materialize(chosen, { repair, mode }), pin: chosen, origin };
  }
  const label = typeof ref === "string" ? location : ref.release;
  throw new Error(alias + (version ? "@" + version : "") + " (" + label + ") 未安装；请运行 " + repair);
}

// 显式选择缺席的可选包仍是错误；列表使用 findDependencySource 自行跳过。
export async function selectDependency(consumerManifest: string, alias: string, ref: DependencyRef, version?: string, mode?: "browse") {
  const selected = await findDependencySource(consumerManifest, alias, ref, version, mode);
  if (!selected) throw new Error(alias + "：可选依赖 " + (isPackageRef(ref) ? ref.package : "") + " 未安装");
  return selected;
}

// 详情只读动作的外置契约或命令的内嵌描述。名称是否可见仍由声明方判断。
export async function verifyDependencyEntry({ file, pin }: ResolvedDependency, kind: "action" | "cli", name: string) {
  if (!pin) return;
  const spec = (kind === "action" ? pin.exports.actions : pin.exports.cli)?.[name];
  if (spec === undefined) return;
  const paths = kind === "action" ? contractFiles(name, spec, pin.artifacts)
    : [typeof spec === "string" ? spec : spec.module];
  for (const path of paths) {
    await materializeArtifact(join(dirname(file), path), pin.artifacts[path], manifestLocation(pin), false);
  }
}
