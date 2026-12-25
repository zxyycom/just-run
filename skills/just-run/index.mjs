import { readFile } from "node:fs/promises";

export default async function skill() {
  // 单文件内嵌原文；源码从本插件的资源目录读取。
  const stdout = "jrRuntime" in import.meta
    ? (await import("./SKILL.md", { with: { type: "text" } })).default
    : await readFile(new URL("./SKILL.md", import.meta.url), "utf8");
  return { stdout, stderr: "", exitCode: 0 };
}
