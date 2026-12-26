import { execFile } from "node:child_process";
import { promisify } from "node:util";

async function client(root: string, entry: string) {
  const { stdout } = await promisify(execFile)("bun", [
    "--no-env-file", "build", entry, "--target=node", "--minify",
  ], { cwd: root, windowsHide: true, encoding: "utf8" });
  if (!stdout.trim()) throw Error("对象存储 " + entry + " 构建结果为空");
  return { content: stdout };
}

// 两个 Node 入口独立构建，全参数入口不带 Settings。
export async function resources({ root }: { root: string }) {
  return {
    "access.mjs": await client(root, "./access.ts"),
    "defaults.mjs": await client(root, "./defaults.ts"),
    index: "./index",
    "README.md": "./README.md",
    "docs/integration.md": "./docs/integration.md",
    "example.txt": { content: "hello" },
    "files.yaml": "./files.yaml",
  };
}
