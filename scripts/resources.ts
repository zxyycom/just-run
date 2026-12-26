import { execFileSync } from "node:child_process";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { stringify } from "yaml";
import delivery from "../plugins/delivery/package.json" with { type: "json" };
import runtime from "../plugins/runtime/package.json" with { type: "json" };
import { compile } from "@just-run/build/compile";
import { build, type ResourceMap } from "@just-run/build";
import { readDocument } from "@just-run/dsl/document";
import { readAll } from "@just-run/declarations/manifest";
import { object } from "@just-run/contracts";
import { settingsEntry, settingsPackage } from "./pack-settings.ts";
import { actionModule, toolActions } from "./tool-actions.ts";

// 同一份正文随插件维护；安装路径供命令帮助、Skill 和离线读者使用。
const topics: Record<string, string> = {
  "plugins/dsl/requests.md": "docs/execution/requests.md",
  "plugins/inputs/request-files.md": "docs/execution/inputs.md",
  "plugins/execution/scheduling.md": "docs/execution/scheduling.md",
  "plugins/execution/context.md": "docs/plugins/usage.md",
  "plugins/actions/binding.md": "docs/plugins/binding.md",
  "plugins/actions/contracts.md": "docs/plugins/contracts.md",
  "plugins/runtime/assembly.md": "docs/plugins/runtime.md",
  "plugins/native-process/python.md": "docs/plugins/native-processes.md",
  "plugins/manager/query.md": "docs/plugins/query.md",
  "plugins/delivery/directory.md": "docs/installation/directory.md",
  "plugins/install/commands.md": "docs/installation/commands.md",
  "plugins/install/dependencies.md": "docs/installation/dependencies.md",
  "plugins/install/releases.md": "docs/installation/releases.md",
  "plugins/build/artifacts.md": "docs/distribution/build.md",
  "plugins/build/resources.md": "docs/distribution/resources.md",
  "plugins/build/standalone.md": "docs/distribution/standalone.md",
  "plugins/build/package.md": "docs/distribution/package.md",
  "plugins/build/composition.md": "docs/distribution/composition.md",
  "plugins/build/versions.md": "docs/distribution/versions.md",
  "plugins/build/imports.md": "docs/distribution/imports.md",
  "plugins/service/hosting/batch-actions.md": "docs/hosting/batch-actions.md",
  "plugins/service/hosting/batches.md": "docs/hosting/batches.md",
  "plugins/service/hosting/events.md": "docs/hosting/events.md",
  "plugins/service/hosting/executions.md": "docs/hosting/executions.md",
  "plugins/service/hosting/files.md": "docs/hosting/files.md",
  "plugins/service/hosting/limits.md": "docs/hosting/limits.md",
  "plugins/service/hosting/management.md": "docs/hosting/management.md",
  "plugins/service/hosting/queue.md": "docs/hosting/queue.md",
  "plugins/service/hosting/recovery.md": "docs/hosting/recovery.md",
  "plugins/service/attachments.md": "docs/service/attachments.md",
  "plugins/service/client-protocol.md": "docs/service/client-protocol.md",
  "plugins/service/clients.md": "docs/service/clients.md",
  "plugins/service/instances.md": "docs/service/instances.md",
};

// 只选能在安装目录里使用的资料和示例。源码、测试和维护记录保留版本链接。
const guides = new Set([
  ...Object.keys(topics),
  "README.md", "docs/development/philosophy.md", "skills/just-run/SKILL.md", "plugins/README.md", "plugins/declarations/README.md",
  "plugins/distribution/README.md", "plugins/manager/README.md",
  "plugins/native-process/README.md",
  "plugins/service/README.md", "plugins/events/README.md", "plugins/time/README.md",
  "plugins/settings/README.md", "plugins/settings/development.md",
  "plugins/settings/providers.md", "plugins/settings/requests.md",
  "docs/installation/start.md", "docs/execution/overview.md",
  "docs/projects/create.md", "docs/projects/manifest.md", "docs/projects/commands.md",
  ...runtime.files.filter(file => file.endsWith(".md")).map(file => "plugins/runtime/" + file),
  "examples/README.md", "examples/plugin-callbacks.md", "examples/project-versions.md", "examples/plugin-package.md",
]);

const repository = resolve(import.meta.dirname, "..");

function sourceRevision() {
  try {
    const revision = execFileSync("git", ["rev-parse", "--show-prefix", "HEAD"], {
      cwd: repository, encoding: "utf8", stdio: "pipe", windowsHide: true,
    }).trim();
    // 源码副本可能放在另一个仓库内，不能使用外层仓库的提交。
    if (/^[a-f0-9]{40}$/.test(revision)) return revision;
  } catch {
    // 从源码压缩包构建时没有 Git 元数据。
  }
}

// 源码布局与安装契约独立。清单、动作模块和资料链接都使用同一份目录映射。
const destinations: Record<string, string> = {
  "plugins/runtime": "packages/runtime",
  "plugins/client-python": "clients/python",
  "plugins/client-rust": "clients/rust",
  "plugins/service": "plugins/just-run/service",
  "plugins/distribution": "plugins/build",
  "plugins/manager": "plugins/just-run/project",
};
function installed(path: string) {
  return topics[path] ?? path.replace(/^plugins\/[^/]+/, dir => destinations[dir] ?? dir);
}

async function documents(resources: ResourceMap) {
  const revision = sourceRevision();
  // 资料按源码路径选择。源码 build 与 distribution 在安装目录同名，不能只按目标路径认领链接。
  const assets = new Set(Object.keys(resources));
  for (const page of guides) {
    const text = await readFile(join(repository, page), "utf8");
    const dir = posix.dirname(page);
    const destination = installed(page);
    // 只处理本仓正文里的相对行内链接。锚点、网址和代码块保持原文。
    const content = text.replace(/^```[^]*?^```|\]\(([^)\s#]+)(#[^)]*)?\)/gm,
      (link: string, path?: string, anchor = "") => {
        if (!path || path.startsWith("/") || /^\w+:/.test(path)) return link;
        const target = posix.join(dir, path);
        const resource = installed(target);
        if (guides.has(target) || assets.has(resource)) {
          const local = posix.relative(posix.dirname(destination), resource);
          return "](" + local + anchor + ")";
        }
        if (!revision) return "]（源码：" + target + anchor + "）";
        const kind = posix.extname(target) ? "blob" : "tree";
        return "（联网）](https://github.com/zxyycom/just-run/" + kind + "/" + revision + "/" + target + anchor + ")";
      });
    resources[destination] = { content };
  }
  return resources;
}

const notes = ["examples/command-tree/jr.yaml", "examples/command-tree/text.mjs", "examples/command-tree/count.yaml"];
const serviceExample = [
  "service.yaml", "request.yaml", "policy.mjs",
  "rank/jr.yaml", "rank/actions.mjs", "rank/sample.mjs", "reader/query.yaml",
].map(file => "examples/service/" + file);

// 用普通动作构建收齐依赖、内联 Schema 并改写模块路径；客户端不交付服务命令和启动器。
async function bundledActions(dir: string, version: string, names?: string[]) {
  const destination = installed(dir);
  const project = await readAll(join(repository, dir, "jr.yaml"));
  const actions = names ? Object.fromEntries(names.map(key => [key, project.actions[key]])) : project.actions;
  const definition = { ...project, cli: {}, actions };
  await using out = await mkdtempDisposable(join(tmpdir(), "jr-client-"));
  const { files, resources: assets } = await build({ definition, args: [out.path] });
  const report = await readDocument(join(out.path, "build.json"));
  if (!object(report) || !object(report.exports)) throw new Error(project.file + "：客户端构建记录缺少 exports");
  const resources: ResourceMap = {
    [destination + "/jr.yaml"]: { content: stringify({
      name: project.name, version, exports: report.exports, resources: assets.length ? assets : undefined,
    }) },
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
    "plugins/runtime/examples/count.mjs", "plugins/runtime/examples/count.ts",
    "plugins/runtime/examples/lifecycle.mjs", "plugins/runtime/examples/table.ts", "plugins/runtime/examples/dashboard.mjs",
    "examples/monitor/jr.yaml", "examples/monitor/account.mjs", "examples/monitor/observe.yaml",
    "plugins/cli/jr.yaml", posix.join("plugins/cli", command.path), "plugins/cli/README.md", "plugins/cli/inputs.md",
    "plugins/cli/examples/command-tree", ...notes, ...serviceExample,
    "examples/video-size/tools/jr.yaml", "examples/video-size/tools/check.mjs",
    "examples/video-size/editor/jr.yaml", "examples/video-size/editor/check.yaml",
    "examples/local.yaml", "examples/shots.yaml", "examples/managed.yaml", "examples/batch.yaml",
    "examples/plugins/count.mjs", "examples/plugins/counts.mjs", "examples/plugins/eagle.mjs",
    "examples/plugins/upload.mjs", "examples/plugins/video.mjs",
  ];
  return documents({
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
    ...await toolActions(version, installed),
    ...await bundledActions("plugins/events", version),
    ...await bundledActions("plugins/time", version),
  });
}
