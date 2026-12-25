import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, cp, mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "../plugins/runtime/package.json" with { type: "json" };
import { compile } from "../plugins/build/compile.ts";
import { runPnpm } from "../plugins/pnpm/pnpm.ts";

const root = resolve(import.meta.dirname, "..");
const source = join(root, "plugins/runtime");
const tsc = join(dirname(fileURLToPath(import.meta.resolve("typescript/package.json"))), "bin/tsc");

export async function packRuntime(directory: string) {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-runtime-"));
  const stage = join(lab.path, "package");
  const entries = new Map(Object.values(manifest.exports).map(file => [file, file.replace(/\.ts$/, ".mjs")]));
  const config = join(lab.path, "tsconfig.json");
  // 入口来自包清单；tsconfig 只补充公开接口引用的共享声明。
  await writeFile(config, JSON.stringify({
    extends: join(source, "tsconfig.json"),
    compilerOptions: { typeRoots: [join(root, "node_modules/@types")] },
    include: Array.from(entries.keys(), file => join(source, file)),
  }));
  function typescript(...args: string[]) {
    execFileSync(process.execPath, [tsc, "-p", config, ...args], { cwd: root, windowsHide: true, stdio: "inherit" });
  }
  typescript();
  typescript("--noEmit", "false", "--declaration", "--emitDeclarationOnly",
    "--noCheck", "--noResolve", "--stripInternal", "--outDir", join(stage, "types"));
  const exports = Object.fromEntries(Object.entries(manifest.exports).map(([entry, file]) => {
    const types = "./types/plugins/runtime/" + file.slice(2).replace(/\.ts$/, ".d.ts");
    return [entry, { types, import: entries.get(file) }];
  }));
  for (const [file, target] of entries) {
    const main = join(source, file);
    const report = await compile(root, main, join(stage, target), main);
    if (file === manifest.exports["./runtime"]) {
      const unexpected = report.inputs.find(file => /(^|\/)(yaml|terminal|cli)(\/|\.ts$)/.test(file));
      if (unexpected) throw new Error("纯运行时不应包含 " + unexpected);
    }
  }
  const guides = manifest.files.filter(file => file.endsWith(".md"));
  await writeFile(join(stage, "package.json"), JSON.stringify({ ...manifest, exports }, null, 2) + "\n");
  for (const file of ["examples", ...guides]) {
    await cp(join(source, file), join(stage, file), { recursive: true });
  }
  const archive = join(lab.path, "library.tgz");
  await runPnpm(stage, ["pack", "--out", archive]);
  const name = manifest.name.replace(/^@/, "").replace("/", "-");
  const target = resolve(directory, name + "-" + manifest.version + ".tgz");
  await mkdir(directory, { recursive: true });
  await copyFile(archive, target, constants.COPYFILE_EXCL);
  return target;
}

if (import.meta.main) {
  const [directory, ...extra] = process.argv.slice(2);
  if (!directory || directory.startsWith("-") || extra.length) throw new Error("用法：pack:runtime <输出目录>");
  console.log(await packRuntime(directory));
}
