import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { compile } from "@just-run/build/compile";
import type { ResourceMap } from "@just-run/build";
import { entryInfo } from "@just-run/sources/metadata";
import { moduleParts, object, type Json } from "@just-run/contracts";
import { readAll, type FullManifest } from "@just-run/declarations/manifest";
import { readSettingsDeclaration } from "@just-run/declarations/settings";
import { expandManifest } from "@just-run/dsl";
import { parseRequest } from "@just-run/dsl/document";
import { installed } from "./guides.ts";

const repository = resolve(import.meta.dirname, "..");
// 普通 Node 宿主保留提供方清单；只有独立发行目录需要挑选动作、合并实现。
const providers = {
  "plugins/declarations/jr.yaml": ["describe", "entry", "documentation", "references"],
  "plugins/distribution/jr.yaml": ["build", "version", "publish", "checksums", "imports"],
  "plugins/manager/jr.yaml": ["install", "add", "use", "update", "remove", "link", "unlink", "setup",
    "deps", "search", "show", "inspect"],
};
export const toolManifests = new Set(Object.keys(providers));
const shared = "plugins/tool-actions.mjs";

export function actionModule(project: FullManifest, name: string) {
  const source = project.actions[name];
  const spec = object(source) ? source.module : source;
  const at = project.file + " exports.actions." + name;
  if (typeof spec !== "string") throw new Error(at + "：需要模块动作");
  return { source, at, ...moduleParts(spec, at) };
}

// 两种随版清单只交付选中的动作。依赖已编入模块，其他导出组是数据，不参与入口选择。
export function actionManifest(project: FullManifest, version: string, actions: Record<string, unknown>,
  { resources, settings }: { resources?: string[]; settings?: Json } = {}) {
  const { commands, buildRuntime, buildWorkers, plugins, deployment, defaultCli, defaultService, exports, ...doc } = project.doc;
  const { cli, services, triggers, ...groups } = object(exports) ? exports : {};
  if (project.defaultAction && !Object.hasOwn(actions, project.defaultAction)) delete doc.defaultAction;
  if (project.settings) doc.settings = settings ?? readSettingsDeclaration(project.settings);
  try {
    const content = stringify({
      ...doc, name: project.name, version, exports: { ...groups, actions }, resources: resources?.length ? resources : undefined,
    });
    // 契约已内联，按交付文本展开，不再从作者目录补读数据。
    expandManifest(parseRequest(content, "yaml"));
    return { content };
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "清单无效";
    throw new Error(project.file + "：随版动作清单生成失败，" + reason, { cause });
  }
}

// 按普通动作构建的规则展开契约，再把各提供方的函数编入同一模块。它们共享体积较大的
// TypeScript 扫描器和构建实现；只输出动作，不把命令树和作者资源一起交付。
export async function toolActions(version: string): Promise<ResourceMap> {
  const { actionMetadata, builderRuntime } = await import("@just-run/build");
  await using stage = await mkdtempDisposable(join(tmpdir(), "jr-tool-actions-"));
  const resources: ResourceMap = {};
  const exports: string[] = [];
  for (const [file, names] of Object.entries(providers)) {
    const destination = installed(file);
    const project = await readAll(join(repository, file));
    const base = dirname(project.file);
    const sharedModule = posix.relative(posix.dirname(destination), shared);
    const actions: Record<string, unknown> = {};
    for (const name of names) {
      const { source, at, path, member } = actionModule(project, name);
      const alias = "action" + exports.length;
      const module = sharedModule + "#" + alias;
      if (object(source)) {
        entryInfo(source, at);
        const { fields } = await actionMetadata(base, source, at, project.limits);
        actions[name] = { ...fields, module };
      } else actions[name] = module;
      exports.push(`export { ${JSON.stringify(member ?? "default")} as ${alias} } from ${JSON.stringify(resolve(base, path))};`);
    }
    resources[destination] = actionManifest(project, version, actions);
  }
  const entry = join(stage.path, "actions.ts");
  const output = join(stage.path, "actions.mjs");
  const runtime = join(stage.path, "runtime.js");
  await writeFile(entry, exports.join("\n") + "\n");
  await compile(repository, entry, output, "官方工具动作", "builder");
  const init = await builderRuntime(fileURLToPath(import.meta.resolve("@just-run/build/standalone")), runtime);
  resources[shared] = { content: 'import { fileURLToPath as __jrToolLauncherPath } from "node:url";\n' +
    'import.meta.jrLauncher=__jrToolLauncherPath(new URL("../just-run.min.mjs", import.meta.url));\n' +
    init + await readFile(output, "utf8") };
  return resources;
}
