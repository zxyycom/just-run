import { execFileSync } from "node:child_process";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { stringify } from "yaml";
import delivery from "../plugins/delivery/package.json" with { type: "json" };
import runtime from "../plugins/runtime/package.json" with { type: "json" };
import { compile } from "@just-run/build/compile";
import { withVersion } from "@just-run/build/version";
import { build, type ResourceMap } from "@just-run/build";
import { readDocument } from "@just-run/dsl/document";
import { readAll } from "@just-run/declarations/manifest";
import { object } from "@just-run/contracts/values";
import { settingsEntry, settingsPackage } from "./pack-settings.ts";
import { actionManifest, actionModule, toolActions } from "./tool-actions.ts";

// 按使用场景选择离线资料。插件专题与自己的入口一起交付，Runtime 同时用于独立 Node 包。
const guides = new Set([
  "README.md", "skills/just-run/SKILL.md", "docs/architecture/principles.md", "docs/releases/upgrade.md",
  "docs/composition/tools.md", "docs/composition/exports.md", "docs/composition/manifest.md",
  "docs/composition/commands.md", "docs/composition/invocation.md",
  "examples/README.md", "examples/command-tree/README.md", "examples/service/README.md",
  "examples/plugin-callbacks.md", "examples/project-versions.md", "examples/plugin-package.md",
  "plugins/README.md", "plugins/launcher/README.md", "plugins/declarations/README.md",
  "plugins/manager/README.md", "plugins/manager/docs/query.md", "plugins/manager/docs/search.md",
  "plugins/capabilities/README.md",
  "plugins/install/README.md", "plugins/install/docs/commands.md", "plugins/install/docs/dependencies.md",
  "plugins/install/docs/releases.md",
  "plugins/settings/README.md", "plugins/settings/docs/development.md",
  "plugins/settings/docs/providers.md", "plugins/settings/docs/requests.md",
  "plugins/actions/README.md", "plugins/actions/docs/binding.md", "plugins/actions/docs/contracts.md",
  "plugins/native-process/README.md", "plugins/native-process/docs/python.md",
  "plugins/inputs/README.md", "plugins/inputs/docs/request-files.md",
  "plugins/dsl/README.md", "plugins/dsl/docs/requests.md", "plugins/local/README.md",
  "plugins/execution/README.md", "plugins/execution/docs/context.md", "plugins/execution/docs/scheduling.md",
  "plugins/events/README.md", "plugins/time/README.md",
  ...runtime.files.filter(file => file.endsWith(".md")).map(file => "plugins/runtime/" + file),
  "plugins/service/README.md", "plugins/service/docs/clients/python-rust.md", "plugins/service/docs/clients/protocol.md",
  "plugins/service/docs/requests/actions.md", "plugins/service/docs/requests/batches.md", "plugins/service/examples/count.md",
  "plugins/service/docs/requests/executions.md", "plugins/service/docs/requests/files.md",
  "plugins/service/docs/operations/instances.md", "plugins/service/docs/operations/attachments.md",
  "plugins/service/docs/operations/events.md", "plugins/service/docs/operations/management.md",
  "plugins/service/docs/operations/limits.md", "plugins/service/docs/operations/queue.md",
  "plugins/service/docs/operations/recovery.md",
  // 随版构建动作由 Distribution 提供入口，具体用法由 Build 与 Delivery 维护。
  "plugins/distribution/README.md", "plugins/build/docs/artifacts.md", "plugins/build/docs/composition.md",
  "plugins/build/docs/imports.md", "plugins/build/docs/package.md", "plugins/build/docs/resources.md",
  "plugins/build/docs/standalone.md", "plugins/build/docs/versions.md",
  "plugins/delivery/README.md", "plugins/delivery/docs/directory.md",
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
  return path.replace(/^plugins\/[^/]+/, dir => destinations[dir] ?? dir);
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
  const entries = { actions: names ?? Object.keys(project.actions) };
  await using out = await mkdtempDisposable(join(tmpdir(), "jr-client-"));
  const { files, resources: assets } = await build({ definition: withVersion(project, version), args: [out.path] }, { entries });
  const report = await readDocument(join(out.path, "build.json"));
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
    "plugins/runtime/examples/count.mjs", "plugins/runtime/examples/count.ts",
    "plugins/runtime/examples/lifecycle.mjs", "plugins/runtime/examples/table.ts", "plugins/runtime/examples/dashboard.mjs",
    "examples/monitor/jr.yaml", "examples/monitor/account.mjs", "examples/monitor/observe.yaml",
    "plugins/cli/jr.yaml", posix.join("plugins/cli", command.path), "plugins/cli/README.md", "plugins/cli/docs/inputs.md",
    "plugins/cli/examples/command-tree", ...notes, ...serviceExample,
    "plugins/manager/examples/jr.yaml", "plugins/manager/examples/search.yaml",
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
    ...await bundledActions("plugins/capabilities", version),
    ...await bundledActions("plugins/events", version),
    ...await bundledActions("plugins/time", version),
  });
}
