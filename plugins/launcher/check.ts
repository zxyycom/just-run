import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import semver from "semver";
import { invocation } from "@just-run/cli/invocation";
import { command } from "@just-run/cli/terminal";
import { currentRuntime } from "@just-run/sources/release";

export const check = command(async () => {
  const host = invocation.getStore();
  const required = host?.launcherOptions?.node;
  if (typeof required !== "string" || !required.trim() || !semver.validRange(required)) {
    throw new Error("启动声明 options.node 需要有效的 Node.js 版本范围");
  }
  const node = process.versions.node;
  if (!semver.satisfies(node, required)) throw new Error("当前 Node.js 版本 " + node + "，JR 要求 " + required);
  const entry = resolve(host?.launcherEntry ?? process.argv[1]);
  const jr = currentRuntime();
  if (!jr) throw new Error((host?.sourceManifest ?? entry) + "：JR 宿主版本未知，请核对宿主清单或制品根描述");
  const root = dirname(host?.sourceManifest ?? entry);
  const readme = join(root, "README.md");
  const hasGuides = statSync(join(root, "skills/just-run/SKILL.md"), { throwIfNoEntry: false })?.isFile()
    && statSync(readme, { throwIfNoEntry: false })?.isFile();
  return { ok: true, jr, node, required, entry, readme: hasGuides ? readme : undefined };
});
