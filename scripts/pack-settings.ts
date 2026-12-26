import { mkdtempDisposable, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, relative, resolve } from "node:path";
import manifest from "../plugins/settings/package.json" with { type: "json" };
import { buildLibrary } from "@just-run/build/library";
import { libraryOptions } from "./pack-library.ts";

const root = resolve(import.meta.dirname, "..");
export const settingsEntry = posix.join("plugins/settings", manifest.exports["."]);

// 安装版资源使用文本映射；Node 库的组织交给通用构建入口。
export async function settingsPackage(version: string, name: "settings" | "settings-requests" = "settings") {
  await using stage = await mkdtempDisposable(join(tmpdir(), "jr-settings-package-"));
  const out = join(stage.path, "package");
  const options = await libraryOptions(join(root, "plugins", name));
  // 随版安装只为使用者直接选定的包提供来源。动态入口自带同版设置实现。
  if (name === "settings-requests") options.packages["@just-run/settings"] = "inline";
  await buildLibrary({ ...options, out, version });
  const files: Record<string, { content: string }> = {};
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const file of await readdir(out, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    const pathInPackage = relative(out, path).replaceAll("\\", "/");
    files["packages/" + name + "/" + pathInPackage] = { content: text.decode(await readFile(path)) };
  }
  return files;
}
