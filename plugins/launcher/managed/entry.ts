// 制备和预检共用同一份入口协议；核对时不执行目标代码。
export function entryScript(name: string) {
  const management = name === "jr-admin";
  const fn = management ? "admin" : "dispatch";
  return `#!/usr/bin/env node
import { dirname } from "node:path";
import { ${fn} } from "../plugins/launcher/managed/${fn}.js";
try {
  await ${fn}(dirname(import.meta.dirname), ${management ? "" : JSON.stringify(name) + ", "}process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "受管入口执行失败");
  process.exitCode = 1;
}
`;
}
