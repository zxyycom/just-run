import { hash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { download, releaseMetadata, selectedManifest } from "@just-run/sources/release";
import { address } from "@just-run/paths/location";
import { deliveryPath, extractDelivery, type Delivery } from "./archive.ts";
import { checkDeliveryNode, deliveryTarget, portableFile } from "./targets.ts";
import { discardDeliveryDirectory, installTree } from "./managed.ts";

const help = `用法：先核验安装器和交付包的来源。首次安装用 --dir 指定新路径或空目录。

JR 离线包（自带安装器，只需 --dir）
  以 JR 发行附件为例：在可信的同版 SHA256SUMS.txt 中找到本包对应的条目，
  确认 SHA-256 一致后，只需这个包即可安装。
  把包放在项目外，在包所在目录运行，按实际情况替换包名和安装目录：
  node ./just-run.install.mjs --dir ./tools/jr
  安装成功时退出码为 0，可能没有输出。
  完整 JR 的离线用法见 --dir 指定目录下的 README.md。
  使用默认命令环境时，可进入安装目录自检：
  cd ./tools/jr
  node ./just-run.min.mjs check
  确认 ok 为 true，entry 指向本次安装的入口，readme 指向上述说明。

独立安装器（--source 和 --from 二选一）
  node ./install.mjs --source <JR 发行清单> --dir <目录>
  node ./install.mjs --from <交付包路径或 HTTPS 地址> --dir <目录>

应用离线包（自带安装器）
  node ./app.install.mjs --dir ./app
  应用入口是安装目录下的 start.mjs，安装时不会启动。
  仅应用首装（含 --from）可用 --port <值>、--data <值> 覆盖允许修改的设置。

原地升级：先停止目标目录的进程并暂停其他写入。
  用 --dir 指定原目录并加 --upgrade。升级保留现场设置。`;

type Options = { directory: string; source?: string; from?: string; upgrade: boolean; port?: string; data?: string };
function parse(args: string[]): Options | undefined {
  if (args.includes("--help")) { console.log(help); return; }
  const values: Record<string, string> = Object.create(null);
  let upgrade = false;
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--upgrade") {
      if (upgrade) throw new Error("--upgrade 重复");
      upgrade = true;
      continue;
    }
    const value = args[++i];
    if (!["--dir", "--source", "--from", "--port", "--data"].includes(key) || key in values || !value || value.startsWith("--")) {
      throw new Error("参数无效：" + key);
    }
    values[key] = value;
  }
  if (!values["--dir"]) throw new Error("需要 --dir");
  if (values["--source"] && values["--from"]) throw new Error("--source 与 --from 不能并用");
  const port = values["--port"], data = values["--data"], source = values["--source"];
  if (port !== undefined || data !== undefined) {
    if (upgrade) throw new Error("升级保留现场设置，请另行修改 port 和 data");
    if (source) throw new Error("--port 和 --data 仅适用于应用包");
  }
  return { directory: resolve(values["--dir"]), source, from: values["--from"], upgrade, port, data };
}

async function online(source: string, stage: string): Promise<Delivery> {
  const location = address(join(process.cwd(), "_"), source);
  const selected = await selectedManifest(location);
  const { pin, refs, deliveryPortable } = releaseMetadata(selected.doc, selected.file);
  if (pin.name !== "just-run") throw new Error("发行身份不是 just-run：" + pin.name);
  if (Object.keys(refs).length) throw new Error("JR 发行清单包含未内联依赖，不能作为独立安装");
  if (!Object.hasOwn(pin.artifacts, "just-run.min.mjs")) throw new Error("JR 发行缺少 just-run.min.mjs");
  for (const name of Object.keys(pin.artifacts)) {
    if (!deliveryPath(name)) throw new Error("发行制品路径无效：" + name);
  }
  let portable = pin.platform === "default" && deliveryPortable;
  for (const [path, spec] of Object.entries(pin.artifacts)) {
    const data = await download(address(selected.file, spec.url));
    if (hash("sha256", data) !== spec.sha256) throw new Error(path + "：SHA-256 摘要不符");
    portable &&= portableFile(path, data);
    const target = join(stage, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data, { flag: "wx", mode: 0o644 });
  }
  return { identity: { kind: "jr", name: pin.name, version: pin.version }, target: deliveryTarget(portable) };
}

export async function main(args: string[], self = fileURLToPath(import.meta.url)): Promise<void> {
  const options = parse(args);
  if (!options) return;
  checkDeliveryNode();
  const parent = dirname(options.directory);
  if (parent === options.directory) throw new Error("不能将文件系统根目录作为安装目录");
  // 首装可创建多级父目录；升级不为无效目标创建目录。
  if (!options.upgrade) await mkdir(parent, { recursive: true });
  const temporary = await mkdtemp(join(parent, ".jr-delivery-"));
  let failure: unknown;
  let switched = false;
  try {
    const stage = join(temporary, "stage");
    await mkdir(stage);
    let result: Delivery;
    if (options.source) {
      result = await online(options.source, stage);
    } else {
      let source = options.from ?? self;
      if (!isAbsolute(source) && /^[a-z][\w+.-]*:/i.test(source)) {
        const url = address(join(process.cwd(), "_"), source);
        if (!url.startsWith("https:")) throw new Error("交付包远程来源仅支持 HTTPS");
        source = join(temporary, "download.install.mjs");
        await writeFile(source, await download(url), { flag: "wx" });
      }
      result = await extractDelivery(source, stage);
    }
    const { identity, target, inputs } = result;
    if (identity.kind === "jr" && (options.port !== undefined || options.data !== undefined)) throw new Error("--port 和 --data 仅适用于应用包");
    const site = { port: options.port, data: options.data };
    await installTree(stage, options.directory, identity, options.upgrade, site, { ...target, inputs });
    switched = true;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await discardDeliveryDirectory(temporary, { cause: failure, switched });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
