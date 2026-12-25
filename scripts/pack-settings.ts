import { execFile } from "node:child_process";
import { mkdtempDisposable, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import manifest from "../plugins/settings/package.json" with { type: "json" };
import { compile } from "../plugins/build/compile.ts";

const root = resolve(import.meta.dirname, "..");
export const settingsEntry = posix.join("plugins/settings", manifest.exports["."]);
const tsc = join(dirname(fileURLToPath(import.meta.resolve("typescript/package.json"))), "bin/tsc");

// Node 包保留运行依赖；脚本和类型均由同一公共入口生成。
export async function settingsPackage(version: string) {
  await using stage = await mkdtempDisposable(join(tmpdir(), "jr-settings-package-"));
  const main = join(stage.path, "index.mjs");
  const types = join(stage.path, "types");
  await compile(root, join(root, settingsEntry), main, settingsEntry, "package", Object.keys(manifest.dependencies));
  // 显式列出公共接口和推断返回类型所需的源码，避免把动态加载的执行器及调度内核带入声明。
  await promisify(execFile)(process.execPath, [
    tsc, "--ignoreConfig", "--declaration", "--emitDeclarationOnly", "--noCheck", "--noResolve",
    "--module", "NodeNext", "--target", "ES2024", "--allowImportingTsExtensions",
    "--rootDir", root, "--outDir", types, settingsEntry,
    "plugins/settings/contract.ts", "plugins/settings/schema.ts", "plugins/settings/providers.ts",
    "plugins/settings/callbacks.ts", "plugins/settings/requests.ts",
    "plugins/contracts/model.ts", "plugins/project/package-name.ts",
  ], { cwd: root, windowsHide: true });

  const published = {
    ...manifest, version,
    exports: { ".": { types: "./types/" + settingsEntry.replace(/\.ts$/, ".d.ts"), import: "./index.mjs" } },
  };
  const files: Record<string, { content: string }> = {
    "packages/settings/package.json": { content: JSON.stringify(published, null, 2) + "\n" },
    "packages/settings/index.mjs": { content: await readFile(main, "utf8") },
  };
  for (const file of await readdir(types, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    const name = relative(stage.path, path).replaceAll("\\", "/");
    files["packages/settings/" + name] = { content: await readFile(path, "utf8") };
  }
  return files;
}
