import { basename, dirname, resolve } from "node:path";
import { actionFields as selectActionFields } from "@just-run/actions/read";
import { readDocument } from "@just-run/dsl/document";
import { entryFields, expandManifest } from "@just-run/dsl";
import { defaultActionName, dependencies } from "@just-run/sources/references";
import { globalFile } from "@just-run/sources/cache";
import { requireManifest } from "@just-run/sources/dependencies";
import { exampleFields } from "@just-run/sources/metadata";
import { object, readQuotas, text, type Json } from "@just-run/contracts";

export async function readManifest(file: string, raw?: Json): Promise<Json> {
  const doc = raw === undefined ? await readDocument(file) : raw;
  try {
    const expanded = expandManifest(doc, file);
    if (object(expanded)) exampleFields(expanded, file);
    return expanded;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "清单格式错误";
    throw new Error("无法展开 " + file + "：" + reason, { cause: error });
  }
}

function table(value: Json | undefined, at: string): Record<string, Json> {
  if (value === undefined) return {};
  if (!object(value)) throw new Error(at + "：需要具名对象");
  return value;
}

function origin(file: string, doc: Record<string, Json>) {
  const name = doc.name === undefined ? basename(dirname(file)) : text(doc.name, file + " name");
  const version = doc.version === undefined ? "local" : text(doc.version, file + " version");
  const description = doc.description === undefined ? "" : text(doc.description, file + " description");
  return { file, doc, name, version, description, refs: dependencies(doc, file, true) };
}

function actionFields(file: string, doc: Record<string, Json>) {
  const limits = "limits" in doc ? readQuotas(doc.limits, file + " limits", "limits") : undefined;
  const actions = table(table(doc.exports, file + " exports").actions, file + " exports.actions");
  const defaultAction = defaultActionName(doc.defaultAction, file + " defaultAction", actions);
  return { limits, actions, defaultAction, plugins: table(doc.plugins, file + " plugins") };
}

function commandFields(file: string, doc: Record<string, Json>, version: string) {
  const cli = table(table(doc.exports, file + " exports").cli, file + " exports.cli");
  const defaultCli = doc.defaultCli === undefined ? undefined : text(doc.defaultCli, file + " defaultCli");
  const settings = doc.settings === undefined ? undefined : { file, version, value: doc.settings };
  return { settings, cli, defaultCli, commands: table(doc.commands, file + " commands") };
}

const shared = ["name", "version", "description", "runtime", "plugins", "devPlugins"];
const examples = ["example", "examples"];

export async function readActions(path: string, raw?: Json, extra: readonly string[] = [], keys?: readonly string[]) {
  const { declarations, fields: doc } = await selectActionFields(path, raw,
    ["description", "runtime", "devPlugins", "defaultAction", ...(keys ? [] : examples), ...extra], keys);
  const { file, actions } = declarations;
  const refs = dependencies(doc, file, true);
  const defaultAction = defaultActionName(doc.defaultAction, file + " defaultAction", actions);
  return { ...declarations, doc, refs, defaultAction };
}

export async function readCommands(path: string, raw?: Json, extra: readonly string[] = []) {
  const file = resolve(path);
  const doc = entryFields(raw === undefined ? await readDocument(file) : raw, file,
    [...shared, ...examples, "commands", "defaultCli", ...extra], ["cli"], { plugins: "byName" });
  const base = origin(file, doc);
  return { ...base, ...commandFields(file, doc, base.version) };
}

export function readSettingsCommands(file: string, raw?: Json) {
  return readCommands(file, raw, ["settings"]);
}

// 不指定种类的点查要保留同名动作和命令；不校验与公开入口无关的定义。
export async function readEntries(path: string, raw?: Json, actions?: readonly string[]) {
  const file = resolve(path);
  const fields = [...shared, "defaultAction", "defaultCli", "commands"];
  if (!actions) fields.push(...examples);
  if (!actions || actions.includes("uses")) fields.push("limits");
  const doc = entryFields(raw === undefined ? await readDocument(file) : raw, file,
    fields, ["actions", "cli"], { actions, plugins: "byName" });
  return allFields(file, doc);
}

export type ActionSource = Awaited<ReturnType<typeof readActions>>;
export type CommandSource = Awaited<ReturnType<typeof readCommands>>;

export async function readGlobal<T>(read: (file: string) => Promise<T>) {
  const file = await globalFile();
  if (file) return read(file);
}

function allFields(file: string, doc: Record<string, Json>) {
  const base = origin(file, doc);
  return { ...base, ...actionFields(file, doc), ...commandFields(file, doc, base.version) };
}

// 只解释声明；依赖地址、模块路径和外置 Schema 保留相对于当前文件的原意。
// 选版得到的原文可直接传入，避免重读或对同一份声明二次展开。
export async function readAll(path: string, raw?: Json) {
  const file = resolve(path);
  return allFields(file, table(await readManifest(file, raw), file));
}

type DeliveryChoices = Record<string, "include" | "omit">;

export function isDevBinding(spec: unknown) {
  return object(spec) && spec.dev === true;
}

// 选择只作用于本项目的直接别名。保留源码绑定，消费方得到普通依赖。
export function deliveryDefinition(manifest: FullManifest, choices: DeliveryChoices = {}) {
  const { commands, ...doc } = manifest.doc;
  if (doc.plugins !== undefined) {
    const plugins: Record<string, Json> = Object.create(null);
    for (const [alias, spec] of Object.entries(manifest.plugins)) {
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
  return allFields(manifest.file, doc);
}

export async function readDeliveryDefinition(path: string, choices?: DeliveryChoices) {
  const file = resolve(path);
  const raw = table(await readDocument(file), file);
  const stripped = Object.hasOwn(raw, "commands");
  delete raw.commands;
  const source = await readAll(file, raw);
  const rewrite = Object.hasOwn(source.doc, "commands")
    || Object.values(source.plugins).some(spec => object(spec) && "dev" in spec);
  if (!rewrite) return { raw, definition: source, stripped };
  // 分组或标记可以来自根级合并，写回展开结果并保留可挂载的原始片段。
  const definition = deliveryDefinition(source, choices);
  const delivered = raw.defs === undefined ? definition.doc : { ...definition.doc, defs: raw.defs };
  return { raw: delivered, definition, stripped: true };
}

export type FullManifest = Awaited<ReturnType<typeof readAll>>;

export async function inspectManifest(file?: string) {
  const { doc } = await readAll(file ?? await requireManifest());
  return doc;
}

// 只有依赖的全局清单沿用发行版管理器；自定义清单的执行和查询都由其公开声明决定。
export function hasOwnCommands(manifest: CommandSource) {
  return manifest.defaultCli !== undefined || Object.keys(manifest.cli).length > 0 || Object.keys(manifest.commands).length > 0;
}
