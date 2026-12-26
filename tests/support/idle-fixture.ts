import { hash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { directory, globalPins } from "../../plugins/sources/cache.ts";
import { manageDependencies } from "../../plugins/install/install.ts";

// 通过实际安装入口在调用方创建的临时 JR_HOME 启用一份离线发行清单。
export async function installHost(root: string, artifact?: string) {
  if (process.env.JR_HOME !== resolve(root, "home")) throw new Error("只允许向测试目录下的 home 安装");
  const feed = join(root, "test-feed");
  await mkdir(feed);
  const worker = new URL("../../plugins/service/child.ts", import.meta.url).href;
  const data = artifact ? await readFile(artifact) : Buffer.from([
    'import { appendFileSync } from "node:fs";',
    'appendFileSync("launches", "1");',
    'await import(' + JSON.stringify(worker) + ');',
  ].join("\n"));
  const file = "host.mjs";
  const target = join(feed, "jr.yaml");
  await writeFile(join(feed, file), data);
  await writeFile(target, JSON.stringify({
    name: "just-run", version: "1.2.3", exports: { cli: { "global-jr": file } },
    artifacts: { default: { [file]: { url: "./" + file, sha256: hash("sha256", data) } } },
  }));
  await manageDependencies("use", { target });
  return join(directory((await globalPins())["just-run"]), file);
}
