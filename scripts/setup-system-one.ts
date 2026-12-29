import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, mkdir, mkdtempDisposable, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { artifact } from "@just-run/build/artifact";
import { absent, checkDirectory } from "@just-run/paths";
import { root } from "./dev-plugins.ts";
import { preparePlugin } from "./setup-development.ts";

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

export async function prepareSystemOneReview() {
  const plugin = "extensions/magpie";
  await preparePlugin(plugin);
  const magpie = join(root, "plugins", plugin);
  const local = join(magpie, ".local");
  await checkDirectory(local, magpie);
  await mkdir(local, { recursive: true });
  await using stage = await mkdtempDisposable(join(local, "pack-"));
  const archive = "magpie.tgz";
  // review 通过 JR 绑定发送动作，不需要构建 Magpie 的 Node 模块和类型声明。
  const packed = await artifact({
    target: "pack", directory: magpie, out: join(stage.path, archive), entries: { actions: ["native"] },
  });
  if (packed.target !== "pack" || packed.name !== "@just-run/magpie" || !packed.entries.actions.includes("native")) {
    throw new Error(magpie + "：review 示例需要 @just-run/magpie 包公开 native 动作");
  }
  execFileSync("tar", ["-xzf", archive], { cwd: stage.path, stdio: "inherit", windowsHide: true });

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
}
