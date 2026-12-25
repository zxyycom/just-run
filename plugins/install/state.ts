import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isMap, isScalar, parseDocument } from "yaml";
import { regularFile } from "./artifact-store.ts";
import { isPackageRef, type ProjectRef } from "./release.ts";
import { absent } from "./sources.ts";
import { readProjectDefinition } from "../project/manifest.ts";
import { object } from "../../packages/runtime/core/model.ts";
import { parseRequest } from "../dsl/request.ts";

export async function readText(file: string) {
  if (await regularFile(file)) return readFile(file, "utf8");
}

export async function replace(file: string, data: string) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, data, { flag: "wx", flush: true });
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch(absent);
  }
}

function sameReference(a?: ProjectRef, b?: ProjectRef) {
  if (!a || !b || typeof a === "string" || typeof b === "string") return a === b;
  if (isPackageRef(a) || isPackageRef(b)) return isPackageRef(a) && isPackageRef(b) && a.package === b.package;
  return a.project === b.project && a.source === b.source && a.version === b.version;
}

export async function projectState(file: string, original?: string) {
  // 读取仍经项目统一校验；只在需要改变声明时编辑未展开的 YAML 节点。
  const raw = original ?? "plugins: {}\n";
  const definition = (text: string) => readProjectDefinition(file, parseRequest(text, "yaml"));
  const current = await definition(raw);
  const { doc, refs, plugins } = current;
  const changes = new Map<string, ProjectRef | undefined>();

  function change(alias: string, spec?: ProjectRef) {
    if (Object.hasOwn(plugins, alias) && !Object.hasOwn(refs, alias)) {
      throw new Error(file + " plugins." + alias + "：已有同名模块");
    }
    if (!sameReference(refs[alias], spec)) changes.set(alias, spec);
  }

  async function render() {
    if (!changes.size) return { next: original, project: current };
    const yaml = parseDocument(raw);
    if (!yaml.has("plugins")) yaml.set("plugins", yaml.createNode({}));
    const table = yaml.get("plugins");
    if (!isMap(table)) throw new Error(file + "：请直接编辑 plugins 的引用来源");
    for (const [alias, spec] of changes) {
      const previous = table.get(alias, true);
      const binding = plugins[alias];
      if (previous === undefined && Object.hasOwn(refs, alias)) {
        throw new Error(file + " plugins." + alias + "：请直接编辑合并来源");
      }
      if (!spec) table.delete(alias);
      else if (isMap(previous) && typeof spec !== "string" && !isPackageRef(spec) && previous.has("project")) {
        const ref = refs[alias];
        if (typeof ref === "string" || isPackageRef(ref)) throw new Error(file + " plugins." + alias + "：请直接编辑声明来源");
        if (spec.source !== ref.source && spec.source) previous.set("source", spec.source);
        if (spec.version !== ref.version && spec.version) previous.set("version", spec.version);
      } else if (isScalar(previous) && typeof binding === "string" && typeof spec !== "string" && !isPackageRef(spec)
        && spec.project === alias && !spec.source && spec.version) {
        // 保留范围简写的引号和行内注释。
        previous.value = spec.version;
      } else {
        // 标记可能由引用或合并提供；替换来源时从展开后的绑定保留交付选择。
        const dev = object(binding) ? binding.dev : undefined;
        const value = dev === undefined ? spec : typeof spec === "string" ? { module: spec, dev } : { ...spec, dev };
        const node = yaml.createNode(value);
        if (isScalar(previous)) {
          node.commentBefore = previous.commentBefore;
          node.comment = previous.comment;
          if (isMap(node)) node.flow = true;
        }
        table.set(alias, node);
      }
    }
    const next = yaml.toString({ lineWidth: 0 }).replaceAll("\n", raw.includes("\r\n") ? "\r\n" : "\n");
    const updated = await definition(next);
    for (const [alias, spec] of changes) {
      if (spec ? !sameReference(spec, updated.refs[alias]) : Object.hasOwn(updated.plugins, alias)) {
        throw new Error(file + " plugins." + alias + "：请直接编辑声明来源");
      }
    }
    // 清单引用可能让一次更改波及其他别名，不能留下与它们的锁不一致的声明。
    for (const alias of new Set([...Object.keys(refs), ...Object.keys(updated.refs)])) {
      if (!changes.has(alias) && !sameReference(refs[alias], updated.refs[alias])) {
        throw new Error(file + " plugins." + alias + "：改动影响其他依赖，请直接编辑声明来源");
      }
    }
    return { next, project: updated };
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
  try {
    if (result !== undefined && previous !== result) await replace(lock, result);
  } catch (cause) {
    if (changed) {
      try {
        if (await readText(file) !== next) throw new Error(file + "：写入期间清单已变化");
        if (original === undefined) await unlink(file);
        else await replace(file, original);
      } catch (rollback) {
        throw new AggregateError([cause, rollback], file + "：无法恢复原声明", { cause });
      }
    }
    throw cause;
  }
}
