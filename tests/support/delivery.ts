import { hash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installerMarker } from "../../plugins/delivery/archive.ts";

const stub = "export default () => 'ok';\n";
type BuildOptions = { entry?: string; installer?: string; portable?: boolean };

// 只模拟打包器消费的构建目录。安装测试显式调用真实安装入口，不执行这些占位脚本。
export async function writeJRBuild(directory: string, { entry = stub, installer = stub + installerMarker, portable }: BuildOptions = {}) {
  await mkdir(directory, { recursive: true });
  async function script(name: string, content: string) {
    await writeFile(join(directory, name), content);
    return { sha256: hash("sha256", content) };
  }
  const report = {
    deliveryPortable: portable,
    files: { "just-run.min.mjs": await script("just-run.min.mjs", entry) },
    resources: {
      "install.mjs": await script("install.mjs", installer),
      "app-start.mjs": await script("app-start.mjs", stub),
    },
  };
  await writeFile(join(directory, "build.json"), JSON.stringify(report));
}
