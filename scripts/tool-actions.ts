import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { stringify } from "yaml";
import { compile } from "../plugins/build/compile.ts";
import type { ResourceMap } from "../plugins/build/resources.ts";
import { bindingOptions, entryInfo, moduleParts } from "../src/config.ts";
import { declarationOptions } from "../plugins/build/declaration.ts";
import { checkSchemas } from "../src/bindings.ts";
import { readProjectDefinition } from "../src/manifest.ts";
import { object } from "../src/model.ts";

const repository = resolve(import.meta.dirname, "..");
const providers = {
  "plugins/build": ["build"],
  "plugins/just-run/project": ["install", "add", "use", "update", "remove", "link", "unlink", "setup",
    "projectList", "projectInfo", "inspect", "pluginList", "pluginInfo"],
};
const shared = "plugins/tool-actions.mjs";

// 按普通动作构建的规则展开契约，再把两个提供方的函数编入同一模块。它们共享体积较大的
// TypeScript 扫描器和构建实现；只输出动作，不把命令树和作者资源一起交付。
export async function toolActions(version: string): Promise<ResourceMap> {
  await using stage = await mkdtempDisposable(join(tmpdir(), "jr-tool-actions-"));
  const resources: ResourceMap = {};
  const exports: string[] = [];
  let sequence = 0;
  for (const [dir, names] of Object.entries(providers)) {
    const project = await readProjectDefinition(join(repository, dir, "jr.yaml"));
    // 没有单独描述或示例的动作仍沿用提供方的公开说明。
    const { description, example, examples } = entryInfo({}, project.doc, project.file);
    const actions: Record<string, unknown> = {};
    for (const name of names) {
      const source = project.actions[name];
      const spec = object(source) ? source.module : source;
      const at = project.file + " exports.actions." + name;
      if (typeof spec !== "string") throw new Error(at + "：需要模块动作");
      let options: unknown = source;
      if (object(source)) {
        entryInfo(source, project.doc, at);
        const normalized = "declaration" in source ? declarationOptions(dirname(project.file), source, at) : source;
        const binding = await bindingOptions(normalized, dirname(project.file), at, project.limits);
        checkSchemas(binding, at);
        const { schema, resultSchema, callbacks } = binding;
        options = { ...normalized, schema, resultSchema, callbacks };
      }
      const { path, member } = moduleParts(spec, project.file + " exports.actions." + name);
      const alias = "action" + sequence++;
      exports.push(`export { ${member ?? "default"} as ${alias} } from ${JSON.stringify(resolve(dirname(project.file), path))};`);
      const module = posix.relative(dir, shared) + "#" + alias;
      actions[name] = object(options) ? { ...options, module } : module;
    }
    resources[dir + "/jr.yaml"] = { content: stringify({
      name: project.name, version, description: description || undefined, example, examples, exports: { actions },
    }) };
  }
  const entry = join(stage.path, "actions.ts");
  const output = join(stage.path, "actions.mjs");
  const runtime = join(stage.path, "runtime.js");
  await writeFile(entry, exports.join("\n") + "\n");
  await compile(repository, entry, output, "官方工具动作", "builder");
  await compile(repository, join(repository, "plugins/build/standalone.ts"), runtime, "构建运行时");
  const packed = deflateSync(await readFile(runtime)).toString("base64");
  resources[shared] = { content: 'import { fileURLToPath as __jrToolLauncherPath } from "node:url";\n' +
    'import.meta.jrLauncher=__jrToolLauncherPath(new URL("../just-run.min.mjs", import.meta.url));\n' +
    "import.meta.jrRuntime=" + JSON.stringify(packed) + ";\n" + await readFile(output, "utf8") };
  return resources;
}
