import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import semver from "semver";
import pkg from "./package.json" with { type: "json" };
import { success } from "./plugins/cli/command.ts";
import { command } from "./plugins/cli/terminal.ts";

export const check = command(async () => {
  const node = process.versions.node;
  const required = pkg.engines.node;
  if (!semver.satisfies(node, required)) throw new Error("当前 Node.js 版本 " + node + "，JR 要求 " + required);
  const entry = resolve(process.argv[1]);
  const root = "jrRuntime" in import.meta ? dirname(entry) : import.meta.dirname;
  const readme = join(root, "README.md");
  const hasGuides = statSync(join(root, "skills/just-run/SKILL.md"), { throwIfNoEntry: false })?.isFile()
    && statSync(readme, { throwIfNoEntry: false })?.isFile();
  return { ok: true, node, required, entry, readme: hasGuides ? readme : undefined };
});

export async function skill() {
  // 源码读取原文；独立文件由构建器内嵌同一份 Markdown，运行时不依赖仓库。
  const markdown = "jrRuntime" in import.meta
    ? (await import("./skills/just-run/SKILL.md", { with: { type: "text" } })).default
    : await readFile(new URL("./skills/just-run/SKILL.md", import.meta.url), "utf8");
  return success(markdown);
}
