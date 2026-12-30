import { unlink } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { regularFile } from "@just-run/paths";
import { readText, replace } from "@just-run/paths/text";
import { isMap, isScalar, parseDocument } from "yaml";
import { isPackageRef, type DependencyRef } from "@just-run/sources/references";
import { readAll } from "@just-run/declarations/manifest";
import { object } from "@just-run/contracts/values";
import { parseRequest } from "@just-run/dsl/document";

function sameReference(a?: DependencyRef, b?: DependencyRef) {
  if (!a || !b || typeof a === "string" || typeof b === "string") return a === b;
  if (isPackageRef(a) || isPackageRef(b)) return isPackageRef(a) && isPackageRef(b) && a.package === b.package;
  return a.release === b.release && a.source === b.source && a.version === b.version;
}

// 只对选源字段求差，沿用旧声明的 project 键。原节点的其他字段不参与替换。
function referenceFields(ref: DependencyRef, legacy: boolean): Record<string, unknown> {
  if (typeof ref === "string") return { module: ref };
  if (!legacy || isPackageRef(ref)) return ref;
  const { release: project, ...fields } = ref;
  return { project, ...fields };
}

export async function manifestState(file: string, original?: string) {
  // 读取仍经项目统一校验；只在需要改变声明时编辑未展开的 YAML 节点。
  const raw = original ?? "plugins: {}\n";
  const parsed = parseRequest(raw, "yaml");
  const current = await readAll(file, parsed);
  const { doc, refs, plugins } = current;
  const changes = new Map<string, DependencyRef | undefined>();

  function change(alias: string, spec?: DependencyRef) {
    if (Object.hasOwn(plugins, alias) && !Object.hasOwn(refs, alias)) {
      throw new Error(file + " plugins." + alias + "：已有同名模块");
    }
    if (sameReference(refs[alias], spec)) changes.delete(alias);
    else changes.set(alias, spec);
  }

  async function edit() {
    const yaml = parseDocument(raw);
    if (!yaml.has("plugins") && !yaml.has("$ref") && !yaml.has("$merge")) yaml.set("plugins", yaml.createNode({}));
    const table = yaml.get("plugins");
    const target = file + " plugins" + (changes.size === 1 ? "." + changes.keys().next().value : "");
    if (!isMap(table) || table.has("$ref") || table.has("$merge")) {
      throw new Error(target + "：请直接编辑 plugins 的引用或合并来源");
    }
    for (const [alias, spec] of changes) {
      if (spec === undefined) {
        table.delete(alias);
        continue;
      }
      const previous = table.get(alias, true);
      const binding = plugins[alias];
      const ref = refs[alias];
      const direct = isMap(previous) && !previous.has("$ref") && !previous.has("$merge");
      if (typeof ref === "string" && object(binding) && (!direct || typeof spec !== "string")
        && Object.keys(binding).some(key => key !== "module" && key !== "dev")) {
        throw new Error(file + " plugins." + alias + "：无法保留绑定配置，请直接编辑声明来源");
      }
      if (direct) {
        const legacy = previous.has("project");
        const before = referenceFields(ref, legacy);
        const after = referenceFields(spec, legacy);
        for (const key of Object.keys(before)) if (after[key] === undefined) previous.delete(key);
        for (const [key, value] of Object.entries(after)) {
          if (value !== undefined && value !== before[key]) previous.set(key, value);
        }
        continue;
      }
      if (isScalar(previous) && typeof binding === "string") {
        const value = typeof spec === "string" ? spec
          : !isPackageRef(spec) && spec.release === alias && !spec.source ? spec.version : undefined;
        if (value !== undefined) {
          previous.value = value;
          continue;
        }
      }
      // 标记可能由引用或合并提供；替换来源时从展开后的绑定保留交付选择。
      const dev = object(binding) ? binding.dev : undefined;
      const value = dev === undefined ? spec : typeof spec === "string" ? { module: spec, dev } : { ...spec, dev };
      const node = yaml.createNode(value);
      if (isScalar(previous) || isMap(previous)) {
        node.commentBefore = previous.commentBefore;
        node.comment = previous.comment;
        if (isMap(node)) node.flow = true;
      }
      table.set(alias, node);
    }
    const text = yaml.toString({ lineWidth: 0 });
    const next = raw.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text;
    let updated;
    try {
      updated = await readAll(file, parseRequest(next, "yaml"));
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : "改写后清单无效";
      throw new Error(target + "：请直接编辑声明来源；" + reason, { cause });
    }
    for (const [alias, spec] of changes) {
      const binding = plugins[alias];
      const lostConfig = typeof spec === "string" && typeof refs[alias] === "string" && object(binding)
        && !isDeepStrictEqual({ ...binding, module: spec }, updated.plugins[alias]);
      if (lostConfig || !sameReference(spec, updated.refs[alias]) || spec === undefined && Object.hasOwn(updated.plugins, alias)) {
        throw new Error(file + " plugins." + alias + "：请直接编辑声明来源");
      }
    }
    return { next, definition: updated };
  }

  async function render({ refreshData = false } = {}) {
    if (!changes.size && (!refreshData || original === undefined)) return { next: original, definition: current };
    // 外部文件可能已改写。复用清单原文的解析结果，让 DSL 按实际引用重新读取数据。
    const result = changes.size
      ? await edit() : { next: original, definition: await readAll(file, parsed) };
    // 引用也可能只改变另一绑定的配置，单看选源结果无法发现。
    const updated = result.definition.plugins;
    const affected = Object.keys(plugins).find(alias =>
      !changes.has(alias) && !isDeepStrictEqual(plugins[alias], updated[alias]))
      ?? Object.keys(updated).find(alias => !Object.hasOwn(plugins, alias) && !changes.has(alias));
    if (affected !== undefined) {
      throw new Error(file + " plugins." + affected + "：改动影响其他依赖，请直接编辑声明来源");
    }
    return result;
  }
  return { doc, refs, plugins, change, render };
}

// 下载、校验、声明展开都完成后才提交。锁替换失败时恢复原声明，链接由外层一并撤回。
export async function saveState(
  file: string, original: string | undefined, next: string | undefined,
  lock: string, previous: string | undefined, result: string | undefined,
) {
  if (await readText(file) !== original || await readText(lock) !== previous) {
    throw new Error(file + "：清单或锁已被修改，请重试");
  }
  const changed = next !== undefined && next !== original;
  if (changed) await replace(file, next);
  if (result === undefined || previous === result) return;
  const written = changed && await regularFile(file);
  try {
    if (changed && await readText(lock) !== previous) throw new Error(lock + "：写入期间锁已变化，请核对原锁");
    await replace(lock, result);
  } catch (cause) {
    if (changed) {
      try {
        const current = await regularFile(file);
        if (!written || !current || written.dev !== current.dev || written.ino !== current.ino
          || written.ctimeNs !== current.ctimeNs || await readText(file) !== next) {
          throw new Error(file + "：写入期间清单已变化");
        }
        if (original === undefined) await unlink(file);
        else await replace(file, original);
      } catch (rollback) {
        throw new AggregateError([cause, rollback], file + "：无法恢复原声明，请保留现场并核对清单和 " + lock, { cause });
      }
    }
    throw cause;
  }
}
