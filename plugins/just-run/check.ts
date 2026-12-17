import { resolve } from "node:path";
import semver from "semver";
import pkg from "../../package.json" with { type: "json" };
import { command } from "./terminal.ts";

export default command(async () => {
  const node = process.versions.node;
  const required = pkg.engines.node;
  if (!semver.satisfies(node, required)) throw new Error("当前 Node.js 版本 " + node + "，JR 要求 " + required);
  return { ok: true, node, required, entry: resolve(process.argv[1]) };
});
