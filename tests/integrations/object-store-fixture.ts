import { join } from "node:path";

export const binding = {
  OBJECT_STORE_ACCOUNT: "a".repeat(32), OBJECT_STORE_BUCKET: "fixture", OBJECT_STORE_PREFIX: "files",
  OBJECT_STORE_SCOPE: "one", OBJECT_STORE_INDEX: import.meta.filename + ".absent",
};
export const jpeg = Buffer.from("ffd8ffe000104a4649460001ffd9", "hex");
export const expires = () => Date.now() + 86_400_000;

export const launcher = join(import.meta.dirname, "../../plugins/just-run/cli.ts");
export const plugin = join(import.meta.dirname, "../../plugins/extensions/object-store");
// 即使上层吞掉异常，误发请求也会使动作或命令进程以非零状态退出。
export const offline = "--import=data:text/javascript,globalThis.fetch=()=>process.exit(78)";

export function isolated(root: string) {
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_OPTIONS: "--no-global-search-paths",
    HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, JR_HOME: join(root, "home"),
  };
}
