import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { stringify } from "yaml";
import { installerMarker } from "../plugins/delivery/archive.ts";
import delivery from "../plugins/delivery/package.json" with { type: "json" };
import { compile } from "@just-run/build/compile";
import { withVersion } from "@just-run/build/version";
import { build, type ResourceMap } from "@just-run/build";
import { readDocument, readJson } from "@just-run/dsl/document";
import { readAll } from "@just-run/declarations/manifest";
import { object } from "@just-run/contracts/values";
import { guideFiles, guides, installed } from "./guides.ts";
import { settingsEntry, settingsPackage } from "./pack-settings.ts";
import { actionManifest, actionModule, toolActions } from "./tool-actions.ts";

const repository = resolve(import.meta.dirname, "..");

const serviceExample = [
  "service.yaml", "request.yaml", "policy.mjs",
  "rank/jr.yaml", "rank/actions.mjs", "rank/sample.mjs", "reader/query.yaml",
].map(file => "examples/service/" + file);

// 用普通动作构建收齐依赖、内联 Schema 并改写模块路径；客户端不交付服务命令和启动器。
async function bundledActions(dir: string, version: string, names?: string[]) {
  const destination = installed(dir);
  const project = await readAll(join(repository, dir, "jr.yaml"));
  const entries = { actions: names ?? Object.keys(project.actions) };
  await using out = await mkdtempDisposable(join(tmpdir(), "jr-client-"));
  const { files, resources: assets } = await build({ definition: withVersion(project, version), args: [out.path] }, { entries });
  const report = await readJson(join(out.path, "build.json"));
  if (!object(report) || !object(report.exports) || !object(report.exports.actions)) {
    throw new Error(project.file + "：随版构建记录缺少 exports.actions");
  }
  const resources: ResourceMap = {
    [destination + "/jr.yaml"]: actionManifest(project, version, report.exports.actions, {
      resources: assets, settings: report.settings,
    }),
  };
  // 随版动作和客户端源码都是文本；遇到二进制资源时不能按 UTF-8 有损转换。
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const file of [...files, ...assets]) {
    resources[destination + "/" + file] = { content: text.decode(await readFile(join(out.path, file))) };
  }
  return resources;
}

// Node 入口可独立复制，不依赖 JR 命令树或源码环境。
async function standalone(entry: string) {
  await using stage = await mkdtempDisposable(join(tmpdir(), "jr-entry-"));
  const target = join(stage.path, "index.mjs");
  await compile(repository, join(repository, entry), target, entry);
  return { content: await readFile(target, "utf8") };
}

async function serviceManifests(): Promise<ResourceMap> {
  const resources: ResourceMap = {};
  for (const file of ["examples/service/jr.yaml", "examples/service/reader/jr.yaml"]) {
    const manifest = await readDocument(join(repository, file));
    if (!object(manifest) || !object(manifest.plugins) || typeof manifest.plugins.svc !== "string") {
      throw new Error(file + "：缺少服务项目引用 plugins.svc");
    }
    const target = posix.join(posix.dirname(file), manifest.plugins.svc);
    const destination = installed(file);
    manifest.plugins.svc = posix.relative(posix.dirname(destination), installed(target));
    resources[destination] = { content: stringify(manifest) };
  }
  return resources;
}

export async function prepare({ version }: { version: string }) {
  // 随版 CLI 可按原清单直接复制使用，保留公开动作的相对路径。
  const cli = await readAll(join(repository, "plugins/cli/jr.yaml"));
  const command = actionModule(cli, "command");
  const files = [
    ...guideFiles, ...serviceExample,
    "plugins/runtime/examples/count.mjs", "plugins/runtime/examples/count.ts",
    "plugins/runtime/examples/lifecycle.mjs", "plugins/runtime/examples/table.ts", "plugins/runtime/examples/dashboard.mjs",
    "examples/monitor/jr.yaml", "examples/monitor/account.mjs", "examples/monitor/observe.yaml",
    "plugins/cli/jr.yaml", posix.join("plugins/cli", command.path),
    "plugins/cli/examples/command-tree/notes.mjs", "plugins/cli/examples/command-tree/standalone.md",
    "plugins/manager/examples/jr.yaml", "plugins/manager/examples/search.yaml",
    "examples/video-size/tools/jr.yaml", "examples/video-size/tools/check.mjs",
    "examples/video-size/editor/jr.yaml", "examples/video-size/editor/check.yaml",
    "examples/local.yaml", "examples/shots.yaml", "examples/managed.yaml", "examples/batch.yaml",
    "examples/plugins/count.mjs", "examples/plugins/counts.mjs", "examples/plugins/eagle.mjs",
    "examples/plugins/upload.mjs", "examples/plugins/video.mjs",
  ];
  const resources = {
    ...Object.fromEntries(files.map(file => [installed(file), "./" + file])),
    ...await serviceManifests(),
    "plugins/settings/index.mjs": await standalone(settingsEntry),
    ...await settingsPackage(version),
    "packages/bundled.json": { content: JSON.stringify(["settings"]) + "\n" },
    // 只把脚本路径交给构建器，不在准备资源时执行安装或启动代码。
    "install.mjs": await standalone(posix.join("plugins/delivery", delivery.exports["./install"])),
    "app-start.mjs": await standalone(posix.join("plugins/delivery", delivery.exports["./start"])),
    ...await bundledActions("plugins/client-python", version),
    ...await bundledActions("plugins/client-rust", version),
    ...await bundledActions("plugins/service", version,
      ["request", "query", "controlExecutions", "queryControl", "queryExecutions"]),
    ...await toolActions(version),
    ...await bundledActions("plugins/capabilities", version),
    ...await bundledActions("plugins/events", version),
    ...await bundledActions("plugins/time", version),
  };
  resources["install.mjs"].content += installerMarker;
  return { ...resources, ...await guides(Object.keys(resources)) };
}
