import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import semver from "semver";
import pkg from "../../package.json" with { type: "json" };
import { command } from "./terminal.ts";

export default command(async () => {
  const node = process.versions.node;
  const required = pkg.engines.node;
  if (!semver.satisfies(node, required)) throw new Error("当前 Node.js 版本 " + node + "，JR 要求 " + required);
  const entry = resolve(process.argv[1]);
  const root = "jrRuntime" in import.meta ? dirname(entry) : resolve(import.meta.dirname, "../..");
  const readme = join(root, "README.md");
  const hasGuides = statSync(join(root, "skills/just-run/SKILL.md"), { throwIfNoEntry: false })?.isFile()
    && statSync(readme, { throwIfNoEntry: false })?.isFile();
  return { ok: true, node, required, entry, readme: hasGuides ? readme : undefined };
});
