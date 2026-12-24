import { execFileSync } from "node:child_process";
import { mkdtempDisposable, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 从同一份 TypeScript 生成两个 Node 入口和声明。JR 动作由 pack 自行转换。
export async function resources({ root }: { root: string }) {
  await using stage = await mkdtempDisposable(join(tmpdir(), "jr-mihomo-"));
  const tsc = join(dirname(fileURLToPath(import.meta.resolve("typescript/package.json"))), "bin/tsc");
  execFileSync(process.execPath, [
    tsc, "--ignoreConfig", "--strict", "--module", "NodeNext", "--target", "ES2024", "--types", "node",
    "--rewriteRelativeImportExtensions", "--declaration", "--outDir", stage.path, "observe.ts", "measure.ts",
  ], { cwd: root, windowsHide: true });
  const files: Record<string, { content: string } | string> = { "README.md": "./README.md" };
  for (const name of await readdir(stage.path)) {
    const target = name.replace(/^(observe|measure)\.(d\.ts|js)$/, (_, entry, suffix) =>
      entry + (suffix === "js" ? ".mjs" : ".d.mts"));
    files[target] = { content: await readFile(join(stage.path, name), "utf8") };
  }
  return files;
}
