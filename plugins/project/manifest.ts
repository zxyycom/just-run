import { stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { readDocument, readManifest, text } from "./config.ts";
import { defaultActionName, dependencies } from "../install/release.ts";
import { object, type Json } from "../../packages/runtime/core/model.ts";
import { readQuotas } from "../dsl/request.ts";

export async function findProject(start = process.cwd()): Promise<string | undefined> {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    const file = join(dir, "jr.yaml");
    const info = await stat(file).catch((error: unknown) => {
      if (!object(error) || error.code !== "ENOENT") throw error;
    });
    if (info?.isFile()) return file;
    if (dirname(dir) === dir) return;
  }
}

export async function requireProject() {
  const file = await findProject();
  if (!file) throw new Error("找不到 jr.yaml，请在项目目录中运行或指定清单文件");
  return file;
}

function table(value: Json | undefined, at: string): Record<string, Json> {
  if (value === undefined) return {};
  if (!object(value)) throw new Error(at + "：需要具名对象");
  return value;
}

// 只解释声明；依赖地址、模块路径和外置 Schema 保留相对于当前文件的原意。
// 选版得到的原文可直接传入，避免重读或对同一份声明二次展开。
export async function readProjectDefinition(path: string, raw?: Json) {
  const file = resolve(path);
  return projectDefinition(file, table(await readManifest(file, raw), file));
}

type DeliveryChoices = Record<string, "include" | "omit">;

export function isDevBinding(spec: unknown) {
  return object(spec) && spec.dev === true;
}

// 选择只作用于本项目的直接别名。保留源码绑定，消费方得到普通依赖。
export function deliveryDefinition(project: ProjectDefinition, choices: DeliveryChoices = {}) {
  const { commands, ...doc } = project.doc;
  if (doc.plugins !== undefined) {
    const plugins: Record<string, Json> = Object.create(null);
    for (const [alias, spec] of Object.entries(project.plugins)) {
      if (isDevBinding(spec) && choices[alias] !== "include") continue;
      if (object(spec) && "dev" in spec) {
        const { dev, ...binding } = spec;
        plugins[alias] = binding;
      } else {
        plugins[alias] = spec;
      }
    }
    doc.plugins = plugins;
  }
  return projectDefinition(project.file, doc);
}

export async function readDeliveryDefinition(path: string, choices?: DeliveryChoices) {
  const file = resolve(path);
  const raw = table(await readDocument(file), file);
  const stripped = Object.hasOwn(raw, "commands");
  delete raw.commands;
  const source = await readProjectDefinition(file, raw);
  const rewrite = Object.hasOwn(source.doc, "commands")
    || Object.values(source.plugins).some(spec => object(spec) && "dev" in spec);
  if (!rewrite) return { raw, definition: source, stripped };
  // 分组或标记可以来自根级合并，写回展开结果并保留可挂载的原始片段。
  const definition = deliveryDefinition(source, choices);
  const delivered = raw.defs === undefined ? definition.doc : { ...definition.doc, defs: raw.defs };
  return { raw: delivered, definition, stripped: true };
}

function projectDefinition(file: string, doc: Record<string, Json>) {
  const name = doc.name === undefined ? basename(dirname(file)) : text(doc.name, file + " name");
  const version = doc.version === undefined ? "local" : text(doc.version, file + " version");
  const description = doc.description === undefined ? "" : text(doc.description, file + " description");
  const limits = "limits" in doc ? readQuotas(doc.limits, file + " limits", "limits") : undefined;
  const refs = dependencies(doc, file, true);
  const exports = table(doc.exports, file + " exports");
  const cli = table(exports.cli, file + " exports.cli");
  const actions = table(exports.actions, file + " exports.actions");
  // 省略 exports 时，插件转导的公开名要等实际绑定后才知道。
  const defaultAction = defaultActionName(doc.defaultAction, file + " defaultAction", doc.exports === undefined ? undefined : actions);
  const defaultCli = doc.defaultCli === undefined ? undefined : text(doc.defaultCli, file + " defaultCli");
  if (defaultCli && !Object.keys(cli).length) throw new Error(file + " defaultCli：需要在 exports.cli 中声明命令树");
  return {
    file, doc, name, version, description, limits, refs,
    settings: doc.settings === undefined ? undefined : { file, version, value: doc.settings },
    plugins: table(doc.plugins, file + " plugins"),
    commands: table(doc.commands, file + " commands"),
    actions, defaultAction, cli, defaultCli,
  };
}

export type ProjectDefinition = Awaited<ReturnType<typeof readProjectDefinition>>;

export async function inspectProject(file?: string) {
  const { doc } = await readProjectDefinition(file ?? await requireProject());
  return doc;
}

// 只有依赖的全局清单沿用发行版管理器；自定义清单的执行和查询都由其公开声明决定。
export function hasOwnCommands(project: ProjectDefinition) {
  return Object.keys(project.cli).length > 0 || Object.keys(project.commands).length > 0;
}
