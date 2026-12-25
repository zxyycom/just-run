import { execFileSync } from "node:child_process";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { parseDocument, stringify } from "yaml";
import runtime from "../packages/runtime/package.json" with { type: "json" };
import { compile } from "../plugins/build/compile.ts";
import { build } from "../plugins/build/index.ts";
import type { ResourceMap } from "../plugins/build/resources.ts";
import { readDocument } from "../plugins/project/config.ts";
import { readProjectDefinition } from "../plugins/project/manifest.ts";
import { object } from "../packages/runtime/core/model.ts";
import { settingsPackage } from "./pack-settings.ts";
import { toolActions } from "./tool-actions.ts";

const cliGuides = ["README.md", "inputs.md"];

// 只选能在安装目录里使用的资料和示例。源码、测试和维护记录保留版本链接。
const guides = [
  "README.md", "docs/development/philosophy.md", "skills/just-run/SKILL.md", "plugins/README.md", "plugins/declarations/README.md",
  ...cliGuides.map(file => "plugins/cli/" + file),
  "plugins/settings/README.md", "plugins/settings/development.md",
  "plugins/settings/providers.md", "plugins/settings/requests.md",
  "docs/installation/start.md", "docs/installation/directory.md", "docs/installation/commands.md",
  "docs/installation/dependencies.md", "docs/installation/releases.md",
  "docs/projects/create.md", "docs/projects/manifest.md", "docs/projects/commands.md",
  "docs/execution/overview.md", "docs/execution/requests.md", "docs/execution/inputs.md", "docs/execution/scheduling.md",
  "docs/plugins/binding.md", "docs/plugins/contracts.md", "docs/plugins/runtime.md", "docs/plugins/usage.md",
  "docs/plugins/native-processes.md", "docs/plugins/query.md",
  "docs/distribution/build.md", "docs/distribution/resources.md", "docs/distribution/standalone.md",
  "docs/distribution/composition.md", "docs/distribution/package.md", "docs/distribution/versions.md",
  "docs/hosting/batches.md", "docs/hosting/batch-actions.md", "docs/hosting/executions.md",
  "docs/hosting/files.md", "docs/hosting/limits.md", "docs/hosting/management.md",
  "docs/hosting/queue.md", "docs/hosting/events.md", "docs/hosting/recovery.md",
  "docs/service/instances.md", "docs/service/attachments.md", "docs/service/clients.md",
  ...runtime.files.filter(file => file.endsWith(".md")).map(file => "packages/runtime/" + file),
  "examples/README.md", "examples/plugin-callbacks.md", "examples/project-versions.md", "examples/plugin-package.md",
];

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

async function documents(prefix: string, pages: string[], resources: ResourceMap, copies: Record<string, string> = {}) {
  const revision = sourceRevision();
  const paths = new Map([...pages, ...Object.keys(resources)].map(file => [posix.join(prefix, file), file]));
  for (const [file, source] of Object.entries(copies)) {
    paths.set(source, file);
    resources[file] = { content: await readFile(join(repository, source), "utf8") };
  }
  for (const page of pages) {
    const text = await readFile(join(repository, prefix, page), "utf8");
    const dir = posix.dirname(page);
    // 只处理本仓正文里的相对行内链接。锚点、网址和代码块保持原文。
    const content = text.replace(/^```[^]*?^```|\]\(([^)\s#]+)(#[^)]*)?\)/gm,
      (link: string, path?: string, anchor = "") => {
        if (!path || path.startsWith("/") || /^\w+:/.test(path)) return link;
        const target = posix.join(prefix, dir, path);
        const local = paths.get(target);
        if (local) return "](" + posix.relative(dir, local) + anchor + ")";
        if (!revision) return "]（源码：" + target + anchor + "）";
        const kind = posix.extname(target) ? "blob" : "tree";
        return "（联网）](https://github.com/zxyycom/just-run/" + kind + "/" + revision + "/" + target + anchor + ")";
      });
    resources[page] = { content };
  }
  return resources;
}

const notes = ["examples/command-tree/jr.yaml", "examples/command-tree/text.mjs", "examples/command-tree/count.yaml"];
const serviceExample = [
  "jr.yaml", "service.yaml", "request.yaml", "policy.mjs",
  "rank/jr.yaml", "rank/actions.mjs", "rank/sample.mjs", "reader/jr.yaml", "reader/query.yaml",
].map(file => "examples/service/" + file);

// 用普通动作构建收齐依赖、内联 Schema 并改写模块路径；客户端不交付服务命令和启动器。
async function bundledActions(dir: string, version: string, names?: string[]) {
  const project = await readProjectDefinition(join(repository, dir, "jr.yaml"));
  const actions = names ? Object.fromEntries(names.map(key => [key, project.actions[key]])) : project.actions;
  const definition = { ...project, cli: {}, actions };
  await using out = await mkdtempDisposable(join(tmpdir(), "jr-client-"));
  const { files } = await build({ definition, args: [out.path] });
  const report = await readDocument(join(out.path, "build.json"));
  if (!object(report) || !object(report.exports)) throw new Error(project.file + "：客户端构建记录缺少 exports");
  const resources: ResourceMap = {
    [dir + "/jr.yaml"]: { content: stringify({ name: project.name, version, exports: report.exports }) },
  };
  for (const file of files) resources[dir + "/" + file] = { content: await readFile(join(out.path, file), "utf8") };
  return resources;
}

// Node 入口可独立复制，不依赖 JR 命令树或源码环境。
async function standalone(entry: string) {
  await using stage = await mkdtempDisposable(join(tmpdir(), "jr-entry-"));
  const target = join(stage.path, "index.mjs");
  await compile(repository, join(repository, entry), target, entry);
  return { content: await readFile(target, "utf8") };
}

export async function prepare({ version }: { version: string }) {
  const files = [
    "clients/python/pyproject.toml", "clients/python/jr_client/__init__.py", "clients/python/jr_client/py.typed",
    "clients/rust/Cargo.toml", "clients/rust/Cargo.lock", "clients/rust/src/lib.rs",
    "packages/runtime/examples/count.mjs", "packages/runtime/examples/count.ts",
    "packages/runtime/examples/lifecycle.mjs", "packages/runtime/examples/table.ts", "packages/runtime/examples/dashboard.mjs",
    "examples/monitor/jr.yaml", "examples/monitor/account.mjs", "examples/monitor/observe.yaml",
    "plugins/cli/command.ts", ...notes, ...serviceExample,
    "examples/video-size/tools/jr.yaml", "examples/video-size/tools/check.mjs",
    "examples/video-size/editor/jr.yaml", "examples/video-size/editor/check.yaml",
    "examples/local.yaml", "examples/shots.yaml", "examples/managed.yaml", "examples/batch.yaml",
    "examples/plugins/count.mjs", "examples/plugins/counts.mjs", "examples/plugins/eagle.mjs",
    "examples/plugins/upload.mjs", "examples/plugins/video.mjs",
  ];
  // 随示例提供的 CLI 动作可以单独复制使用，去掉只在本仓构建说明时使用的动作。
  const manifest = "plugins/cli/jr.yaml";
  const cli = parseDocument(await readFile(join(repository, manifest), "utf8"));
  cli.delete("resources");
  return documents("", guides, {
    ...Object.fromEntries(files.map(file => [file, "./" + file])),
    "plugins/settings/index.mjs": await standalone("plugins/settings/index.ts"),
    ...await settingsPackage(version),
    "packages/bundled.json": { content: JSON.stringify(["settings"]) + "\n" },
    "install.mjs": await standalone("plugins/delivery/install.ts"),
    "app-start.mjs": await standalone("plugins/delivery/start.ts"),
    [manifest]: { content: cli.toString() },
    ...await bundledActions("plugins/just-run/service", version,
      ["request", "query", "controlExecutions", "queryControl", "queryExecutions"]),
    ...await toolActions(version),
    ...await bundledActions("plugins/events", version),
    ...await bundledActions("plugins/time", version),
  });
}

export function cli() {
  return documents("plugins/cli", cliGuides, {}, Object.fromEntries(notes.map(file => [file, file])));
}
