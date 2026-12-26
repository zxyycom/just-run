import { realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { absent } from "@just-run/paths";
import { invocation as active, launcher } from "@just-run/cli/invocation";
import { home } from "@just-run/sources/cache";
import { sameLocation } from "@just-run/paths/location";
import { findManifest } from "@just-run/sources/dependencies";

// 从全局入口查看本地项目时，示例使用管理器声明的默认入口。
export function localLauncher() {
  return active.getStore()?.localLauncher ?? launcher();
}

// 点名依赖时，临时版本只能相对显式指定的本地项目及其锁解析。
export function checkAliasVersion(directory: unknown, version: unknown) {
  if (version !== undefined && directory === undefined) throw new Error("按别名使用 --version 需要显式指定 --in <目录>");
}

// 管理器的 undefined 表示全局。显式目录只找该目录，不沿父目录误改其他项目。
export async function consumerManifest(directory?: unknown, allowNodePackage = false): Promise<string | undefined> {
  let file: string | undefined;
  if (directory === undefined) {
    const selected = active.getStore();
    if (selected && "file" in selected) return selected.file;
    file = await findManifest();
    if (!file) return;
  } else {
    if (typeof directory !== "string" || !directory.trim()) throw new Error("--in 需要项目目录");
    file = resolve(directory, "jr.yaml");
    const manifest = await stat(file).catch(absent);
    const target = !manifest && allowNodePackage
      ? await stat(resolve(directory, "package.json")).catch(absent)
      : manifest;
    if (!target?.isFile()) throw new Error("--in 找不到清单：" + file);
  }
  const root = await realpath(dirname(file));
  const globalRoot = home();
  const realGlobalRoot = await realpath(globalRoot).catch(absent);
  // 显式项目目标不能通过目录别名落到全局；本地引用也从真实目录起算。
  if (sameLocation(dirname(file), globalRoot) || (realGlobalRoot && sameLocation(root, realGlobalRoot))) {
    if (directory !== undefined) throw new Error("--in 不能指向全局环境");
    return;
  }
  return join(root, "jr.yaml");
}
