import { execFile } from "node:child_process";
import { promisify } from "node:util";

// JR 构建 Node 命令树；本机凭据及 S3 由同包的 Bun 入口处理。
export async function resources({ root }: { root: string }) {
  async function bundle(entry: string) {
    const { stdout } = await promisify(execFile)("bun", [
      "--no-env-file", "build", entry, "--target=bun", "--minify",
    ], { cwd: root, windowsHide: true, encoding: "utf8" });
    if (!stdout.trim()) throw Error("对象存储执行程序构建结果为空");
    return { content: stdout };
  }
  return {
    "worker.ts": await bundle("./worker.ts"),
    "access.mjs": await bundle("./access.ts"),
    "README.md": "./README.md",
    "integration.md": "./integration.md",
    "example.txt": { content: "hello" },
    "files.yaml": "./files.yaml",
    "hit.sql": "./index/hit.sql",
    "remember.sql": "./index/remember.sql",
    "schema.sql": "./index/schema.sql",
    "prune.sql": "./index/prune.sql",
  };
}
