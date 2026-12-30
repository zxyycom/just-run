import { constants } from "node:fs";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import { stringify } from "yaml";
import { withVersion } from "@just-run/build/version";
import { child, isStringArray, object, pointerParts, text } from "@just-run/contracts";
import { commandRuntime, localModule } from "@just-run/declarations/command-runtime";
import { listEntries } from "@just-run/declarations/discovery";
import { readCommands, readDeliveryDefinition, type FullManifest } from "@just-run/declarations/manifest";
import { entryFiles } from "@just-run/declarations/references";
import { checkDirectory, regularFile } from "@just-run/paths";
import pkg from "../package.json" with { type: "json" };
import launcherPackage from "../plugins/launcher/package.json" with { type: "json" };
import { guideFiles, guides } from "./guides.ts";
import { emitted, emitModules, repositoryPath } from "./node-modules.ts";
import { toolManifests } from "./tool-actions.ts";

const root = resolve(import.meta.dirname, "..");
const launcher = local(join(root, "plugins/launcher/package.json"), launcherPackage.exports["./source"]);
const bin = { jr: "bin/jr.js", "global-jr": "bin/global-jr.js" };

function local(file: string, path: string) {
  if (isAbsolute(path) || /[:\\\0]/.test(path)) {
    throw new Error(file + "：需要仓库内相对路径 " + path);
  }
  return repositoryPath(root, resolve(dirname(file), path));
}

async function sourceFile(path: string) {
  const file = join(root, path);
  await checkDirectory(dirname(file), root);
  if (!await regularFile(file)) throw new Error("找不到交付所需文件：" + file);
  return file;
}

// 只回填 Declarations 在展开后的清单中识别的模块字段。示例、Schema 和帮助里的同名字符串是数据。
function rewriteEntries(owner: FullManifest, modules: Set<string>, assets: Set<string>) {
  const { file, doc, plugins, refs, actions, cli } = owner;
  function module(path: string) {
    modules.add(local(file, path));
    return emitted(path);
  }
  const { action, commands } = entryFiles((field, path, kind, phase) => {
    if (phase === "build") throw new Error(file + field + "：宿主不交付开发期类型声明");
    if (kind !== "module") {
      assets.add(local(file, path));
      return;
    }
    const parts = pointerParts(field);
    const key = parts.pop();
    let parent: unknown = doc;
    for (const part of parts) {
      parent = Array.isArray(parent) ? parent[Number(part)] : object(parent) ? parent[part] : undefined;
    }
    if (!key || !object(parent) || typeof parent[key] !== "string" || !parent[key].startsWith(path)) {
      throw new Error(file + field + "：找不到模块声明 " + path);
    }
    parent[key] = module(path) + parent[key].slice(path.length);
  });
  commands(cli);
  for (const [name, spec] of Object.entries(actions)) action(spec, child("/exports/actions", name));
  for (const [name, spec] of Object.entries(plugins)) {
    if (!Object.hasOwn(refs, name)) action(spec, child("/plugins", name));
  }

  // 启动策略和工作进程由清单选定，不一定出现在静态 import 中。
  const { buildWorkers, buildRuntime } = doc;
  if (buildWorkers !== undefined) {
    if (!object(buildWorkers)) throw new Error(file + " buildWorkers：需要具名对象");
    for (const [name, path] of Object.entries(buildWorkers)) {
      const entry = text(path, file + " buildWorkers." + name);
      localModule(file, entry, "buildWorkers." + name);
      buildWorkers[name] = module(entry);
    }
  }
  if (buildRuntime !== undefined) {
    if (!object(buildRuntime)) throw new Error(file + " buildRuntime：需要具名对象");
    for (const [name, spec] of Object.entries(buildRuntime)) {
      commandRuntime(file, name, spec);
      if (typeof spec === "string") buildRuntime[name] = module(spec);
      else if (object(spec)) {
        spec.module = module(text(spec.module, file + " buildRuntime." + name));
        if (spec.start !== undefined) spec.start = module(text(spec.start, file + " buildRuntime." + name));
      }
    }
  }
}

async function prepare(out: string, host: FullManifest) {
  // 普通宿主保留源码布局，不运行制作独立发行版和离线安装器的资源动作。
  const documents = await guides(guideFiles);
  const resources = new Set([...guideFiles, ...Object.keys(documents)]);
  host.doc.resources = [...resources];
  const modules = new Set([launcher]);
  const assets = new Set(guideFiles);
  async function output(path: string) {
    const target = join(out, path);
    await checkDirectory(dirname(target), out);
    await mkdir(dirname(target), { recursive: true });
    return target;
  }

  // 随版工具可按原路径独立绑定，不把仓库的开发绑定加回宿主清单。
  const manifests = new Set(["jr.yaml", ...toolManifests]);
  for (const path of manifests) {
    let owner = path === "jr.yaml" ? host : (await readDeliveryDefinition(await sourceFile(path))).definition;
    if (toolManifests.has(path) && owner.doc.version === undefined) owner = withVersion(owner, host.version);
    const { file, refs, doc } = owner;
    for (const [alias, ref] of Object.entries(refs)) {
      if (typeof ref !== "string") throw new Error(file + " plugins." + alias + "：宿主需要本地子清单");
      manifests.add(local(file, ref));
    }
    if (owner !== host && doc.resources !== undefined) {
      if (!isStringArray(doc.resources)) throw new Error(file + "：需明确选择宿主随附资源");
      for (const resource of doc.resources) {
        if (resource.split("/").includes("..") || !resources.has(local(file, resource))) {
          throw new Error(file + "：宿主未随附资源 " + resource);
        }
      }
    }
    rewriteEntries(owner, modules, assets);
    await writeFile(await output(path), stringify(doc), { flag: "wx" });
  }

  // 从交付副本检查挂载，不能借用仓库的开发绑定。
  const delivered = await readCommands(join(out, "jr.yaml"), undefined, ["buildRuntime"]);
  const commands = await listEntries(delivered, undefined, undefined, "cli");
  const runtimes = delivered.doc.buildRuntime;
  await mkdir(join(out, "bin"));
  for (const [name, path] of Object.entries(bin)) {
    if (!commands.some(entry => entry.kind === "cli" && entry.name === name && entry.tree)
      || !object(runtimes) || !commandRuntime(delivered.file, name, runtimes[name]).start) {
      throw new Error(host.file + "：缺少命令树或启动策略 " + name);
    }
    const script = `#!/usr/bin/env node
import { join } from "node:path";
import { startSource } from ${JSON.stringify("../" + emitted(launcher))};
process.env.JR_INVOKED_AS = ${JSON.stringify(name)};
const root = join(import.meta.dirname, "..");
let globalLauncherEntry = join(root, ${JSON.stringify(bin["global-jr"])});
// 受管调用显式选择跟随时，只给这次建链传入稳定入口。
if (process.argv[2] === "--jr-managed-link" && process.argv[4] === "link") {
  globalLauncherEntry = process.argv[3];
  process.argv.splice(2, 2);
}
await startSource(join(root, "jr.yaml"), { globalLauncherEntry });
`;
    await writeFile(join(out, path), script, { flag: "wx", mode: 0o755 });
  }
  for (const [path, { content }] of Object.entries(documents)) {
    await writeFile(await output(path), content, { flag: "wx" });
  }
  for (const path of assets) {
    await copyFile(await sourceFile(path), await output(path), constants.COPYFILE_EXCL);
  }
  const dependencies = await emitModules(root, out, modules, assets);
  const { name, version, description } = host;
  const manifest = { name, version, description, type: "module", engines: pkg.engines, bin, dependencies };
  await writeFile(join(out, "package.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
}

const [directory, trial, ...extra] = process.argv.slice(2);
if (!directory?.trim() || directory.startsWith("-") || extra.length) {
  throw new Error("用法：node scripts/prepare-node-project.ts <新目录> [精确版本]");
}
const { definition } = await readDeliveryDefinition(await sourceFile("jr.yaml"));
const host = withVersion(definition, trial ?? definition.version);
const out = resolve(directory);
await checkDirectory(dirname(out), parse(out).root);
await mkdir(dirname(out), { recursive: true });
// 末级目录必须由本次独占创建。创建失败不能进入回收分支。
await mkdir(out);
try {
  await prepare(out, host);
} catch (error) {
  await rm(out, { recursive: true, force: true });
  throw error;
}
console.log(JSON.stringify({ name: host.name, version: host.version, directory: out, bin }));
