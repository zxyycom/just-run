import { readFile } from "node:fs/promises";
import { success } from "../cli/command.ts";

export default async function skill() {
  // 源码读取原文；独立文件由构建器内嵌同一份 Markdown，运行时不依赖仓库。
  const markdown = "jrRuntime" in import.meta
    ? (await import("../../skills/just-run/SKILL.md", { with: { type: "text" } })).default
    : await readFile(new URL("../../skills/just-run/SKILL.md", import.meta.url), "utf8");
  return success(markdown);
}
