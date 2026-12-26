import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { moduleParts } from "@just-run/project/config";
import { checkSchemas, preflight, validate } from "@just-run/contracts/bindings";
import type { ProjectDefinition } from "@just-run/project";
import { object, type Binding, type Json } from "@just-run/contracts";
import { listProject, selectAction } from "@just-run/project/discovery";
import { commandTarget } from "@just-run/cli/mounts";
import { checkCommandExamples } from "@just-run/cli/tree";
import { samples } from "./describe.ts";

async function checkFile(path: string, at: string) {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw new Error(at + "：请检查目标文件 " + path);
}

function checkInput(action: string, input: Json, at: string, registry: Map<string, Omit<Binding, "plugin">>) {
  try {
    preflight([{ id: "input", action, input, sources: {} }], registry);
  } catch (cause) {
    throw new Error(at + "：" + (cause instanceof Error ? cause.message : "示例输入无效"), { cause });
  }
}

// 随版项目单独检查，普通作者的简写和旧清单仍可查询和运行。
export async function checkProjectExamples(project: ProjectDefinition, supplied: string[] = []) {
  const { file, doc } = project;
  if ("example" in doc) throw new Error(file + ".example：随版声明请改用 examples 数组");
  const entries = await listProject(project);
  const registry = new Map<string, Omit<Binding, "plugin">>();
  for (const name of supplied) registry.set(name, { version: "fixture" });
  for (const item of entries) if (item.kind === "action") registry.set(item.name, item);
  for (const item of entries) {
    const at = file + " " + item.kind + "." + item.name;
    const spec = (item.kind === "action" ? project.actions : project.cli)[item.name];
    if (object(spec) && "example" in spec) throw new Error(at + ".example：随版声明请改用 examples 数组");
    if (item.kind === "cli") {
      if (!item.tree) {
        await checkFile(item.entry, at);
        continue;
      }
      const examples = checkCommandExamples(item.tree, at);
      for (const [key, binding] of item.targets) {
        if (binding.manifest !== file) continue; // 挂载目标由声明项目核对。
        const ref = commandTarget(binding.target, at);
        if (ref.kind === "action") {
          try {
            const target = await selectAction(project, ref.action);
            registry.set(ref.action, target.settings);
            if (target.module) await checkFile(resolve(dirname(target.owner.file), moduleParts(target.module, at).path), at);
          } catch (cause) {
            throw new Error(at + ".call $" + ref.action + "：" + (cause instanceof Error ? cause.message : "未找到动作"), { cause });
          }
          for (const example of examples.get(key) ?? []) checkInput(ref.action, example.input, example.at, registry);
        } else await checkFile(resolve(dirname(file), ref.path), at);
      }
      continue;
    }
    const module = typeof spec === "string" ? spec : object(spec) ? spec.module : undefined;
    if (typeof module === "string") await checkFile(resolve(dirname(file), moduleParts(module, at).path), at);
    checkSchemas(item, at);
    for (const [i, input] of (samples(item).examples ?? []).entries()) {
      const id = at + ".examples[" + i + "]";
      checkInput(item.name, input, id, registry);
    }
  }
  return entries.length;
}

// 仅供受信、隔离的验收调用。预期单独给出，不能从示例对象的业务字段提取。
export async function verifyActionExample(
  project: ProjectDefinition, { action, index, expected }: { action: string; index: number; expected: Json },
) {
  const at = project.file + " action." + action + ".examples[" + index + "]";
  const entries = await listProject(project, undefined, action, "action");
  const entry = entries.find(item => item.kind === "action" && item.name === action);
  if (entry?.kind !== "action") throw new Error(at + "：找不到公开动作");
  const input = samples(entry).examples?.[index];
  if (input === undefined) throw new Error(at + "：找不到示例，序号从 0 开始");
  validate(entry, "resultSchema", expected, at + ".expected");
  try {
    const { projectLoader } = await import("@just-run/project/load");
    const { runAction } = await import("@just-run/cli/target");
    const registry = await projectLoader(project)(action, input);
    const result = await runAction(action, input, registry);
    if (!isDeepStrictEqual(result, expected)) throw new Error("expected 与实际结果不符");
    return result;
  } catch (cause) {
    throw new Error(at + "：" + (cause instanceof Error ? cause.message : "示例执行失败"), { cause });
  }
}
