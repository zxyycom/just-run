import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { commandCheck, defineConfig, run } from "@zxyycom/vibe-check";
import { documentationLinks } from "./docs.ts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));

function command(checkId: string, args: string[]) {
  return commandCheck({
    checkId, displayName: checkId, executable: process.execPath, arguments: args,
    environment: { mode: "inherit" }, timeoutMs: 120_000, outputByteLimit: 4 * 1024 * 1024,
  });
}

async function main() {
  const { values: { scope, help } } = parseArgs({
    options: { scope: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (help) {
    console.log("bun run gate [--scope relations]：检查类型和仓库文档的本地链接与锚点；可追加同批关系验证。");
    console.log("bun run docs：按需审阅长页、目录密度、散页和入口可达性，仅作提示。");
    return 0;
  }
  if (scope !== undefined && scope !== "relations") {
    console.error("未知检查范围：" + scope + "。可用范围：relations。");
    return 2;
  }

  const checks = [
    command("typecheck", ["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"]),
    documentationLinks,
  ];
  if (scope) checks.push(command("relations", ["workflows/relations.ts"]));
  const result = await run(defineConfig({
    checks, outputs: { machinePublication: { enabled: false } },
  }), { projectRoot });
  if (result.kind === "completed" && result.aggregate === "passed") return 0;
  if ("diagnostic" in result) console.error(result.diagnostic);
  return 1;
}

process.exitCode = await main();
