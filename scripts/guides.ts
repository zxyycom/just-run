import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { checkDirectory, regularFile } from "@just-run/paths";
import { checkArtifactPaths } from "@just-run/sources/release";
import runtime from "../plugins/runtime/package.json" with { type: "json" };

// Skill 与示例原样交付。只有下方正文需要按交付目录改写链接。
export const guideFiles = [
  "skills/just-run/SKILL.md",
  "examples/command-tree/jr.yaml", "examples/command-tree/text.mjs", "examples/command-tree/count.yaml",
  "examples/public-modules/package.json", "examples/public-modules/tsconfig.json",
  "examples/public-modules/main.mts", "examples/public-modules/confirm.mts",
  "plugins/cli/examples/command-tree/jr.yaml", "plugins/cli/examples/command-tree/text.mjs",
];

// 按使用场景选择离线资料。插件专题与自己的入口一起交付，Runtime 同时用于独立 Node 包。
const pages = new Set([
  "README.md", "docs/architecture/principles.md", "docs/releases/upgrade.md",
  "docs/composition/tools.md", "docs/composition/exports.md", "docs/composition/manifest.md",
  "docs/composition/commands.md", "docs/composition/invocation.md", "docs/composition/node-modules.md",
  "examples/README.md", "examples/command-tree/README.md", "examples/service/README.md",
  "examples/plugin-callbacks.md", "examples/project-versions.md", "examples/plugin-package.md",
  "plugins/README.md", "plugins/launcher/README.md", "plugins/launcher/docs/managed.md", "plugins/declarations/README.md",
  "plugins/manager/README.md", "plugins/manager/docs/query.md", "plugins/manager/docs/search.md",
  "plugins/capabilities/README.md", "plugins/cli/README.md", "plugins/cli/docs/inputs.md",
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
export function installed(path: string) {
  return path.replace(/^plugins\/[^/]+/, dir => destinations[dir] ?? dir);
}

// Skill 直接列出资料路径，两个目标共用同一套文档布局；Node 项目的实现模块仍沿用源码路径。
export async function guides(files: string[]) {
  checkArtifactPaths([...files, ...Array.from(pages, installed)]);
  const resources: Record<string, { content: string }> = {};
  const revision = sourceRevision();
  // 资料按源码路径选择。源码 build 与 distribution 在安装目录同名，不能只按目标路径认领链接。
  const assets = new Set(files);
  for (const page of pages) {
    const file = join(repository, page);
    await checkDirectory(dirname(file), repository);
    if (!await regularFile(file)) throw new Error("缺少随版说明：" + file);
    const text = await readFile(file, "utf8");
    const dir = posix.dirname(page);
    const destination = installed(page);
    // 只处理本仓正文里的相对行内链接。锚点、网址和代码块保持原文。
    const content = text.replace(/^```[^]*?^```|\]\(([^)\s#]+)(#[^)]*)?\)/gm,
      (link: string, path?: string, anchor = "") => {
        if (!path || path.startsWith("/") || /^\w+:/.test(path)) return link;
        const target = posix.join(dir, path);
        const resource = installed(target);
        if (pages.has(target) || assets.has(resource)) {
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
