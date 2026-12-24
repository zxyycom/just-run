import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, mkdir, mkdtempDisposable, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { root } from "../../scripts/dev-plugins.ts";
import { preparePlugin } from "../../scripts/setup-development.ts";
import { checkDirectory } from "../../src/artifact-store.ts";
import { absent } from "../../src/install-sources.ts";
import { readProjectDefinition } from "../../src/manifest.ts";
import { packPlugin } from "../build/package.ts";

// 只替换本脚本生成、之后未被手工改过的目录。记录空目录，拒绝链接及其它特殊文件。
const marker = ".jr-development.json";
async function inventory(dir: string) {
  const entries = [];
  for (const name of (await readdir(dir, { recursive: true })).sort()) {
    if (name === marker) continue;
    const file = join(dir, name);
    const stat = await lstat(file);
    if (stat.isDirectory()) entries.push([name, null]);
    else if (stat.isFile()) entries.push([name, hash("sha256", await readFile(file))]);
    else throw new Error("请先移走非开发制品：" + file);
  }
  return JSON.stringify(entries);
}

// 作者需要两个包的真实导出。Metrics 从 dist 导出，Magpie 的 Node 入口由 JR pack 生成。
await preparePlugin("magpie");
execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", "packages/metrics/tsconfig.json"],
  { cwd: root, stdio: "inherit", windowsHide: true });

const magpie = join(root, "plugins/magpie");
const local = join(magpie, ".local");
await checkDirectory(local, magpie);
await mkdir(local, { recursive: true });
await using stage = await mkdtempDisposable(join(local, "pack-"));
await packPlugin(await readProjectDefinition(join(magpie, "jr.yaml")), [join(stage.path, "magpie.tgz")]);
execFileSync("tar", ["-xzf", "magpie.tgz"], { cwd: stage.path, stdio: "inherit", windowsHide: true });

// 放在 Magpie 目录下，从它自己的 node_modules 解析依赖。备份在清理范围之外，回滚受阻也能找回。
const target = join(local, "system-one"), previous = target + ".previous";
const next = join(stage.path, "package");
await writeFile(join(next, marker), await inventory(next), { flag: "wx" });
await checkDirectory(target, local);
if (await lstat(previous).catch(absent)) throw new Error("请先核对上次准备留下的备份：" + previous);
const installed = await lstat(target).catch(absent);
if (installed) {
  const file = join(target, marker);
  if (!(await lstat(file).catch(absent))?.isFile() || await readFile(file, "utf8") !== await inventory(target)) {
    throw new Error("目录中有未受管内容，请先移走：" + target);
  }
  await rename(target, previous);
}
try {
  await rename(next, target);
} catch (error) {
  if (installed) {
    try {
      await rename(previous, target);
    } catch (rollback) {
      throw new AggregateError([error, rollback], "Magpie 开发制品换入及回滚失败，请核对备份：" + previous, { cause: error });
    }
  }
  throw error;
}
if (installed) await rm(previous, { recursive: true });
