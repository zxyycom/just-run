import { execFile } from "node:child_process";
import { promisify } from "node:util";

// 发送端可直接导入独立的 Node 模块，无需加载 JR 的命令树。
export async function resources({ root }: { root: string }) {
  const { stdout } = await promisify(execFile)("bun", [
    "--no-env-file", "build", "./access.ts", "--target=node", "--minify",
  ], { cwd: root, windowsHide: true, encoding: "utf8" });
  if (!stdout.trim()) throw Error("对象存储发送端构建结果为空");
  return {
    "access.mjs": { content: stdout },
    index: "./index",
    "README.md": "./README.md",
    "integration.md": "./integration.md",
    "example.txt": { content: "hello" },
    "files.yaml": "./files.yaml",
  };
}
