import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { absent, regularFile } from "@just-run/paths";
import { readText } from "@just-run/paths/text";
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

function sameFile(a?: BigIntStats, b?: BigIntStats) {
  return a?.dev === b?.dev && a?.ino === b?.ino;
}

// 规划和撤链期间文件也可能被换入，不能等到保存时才认领路径上的文件。
export async function readStateFile(file: string) {
  const info = await regularFile(file);
  return { file, info, text: info && await readFile(file, "utf8") };
}

export type StateFile = Awaited<ReturnType<typeof readStateFile>>;

export async function checkStateFile({ file, info, text }: StateFile) {
  const current = await readText(file);
  const now = await regularFile(file);
  if (current !== text || !sameFile(info, now) || info?.ctimeNs !== now?.ctimeNs) {
    throw new Error(file + "：写入期间文件已变化，请保留现场并核对声明和锁");
  }
}

// 正向与回滚都先准备好临时文件。刷盘期间即使换入同内容的文件也不能覆盖。
async function replaceChecked(before: StateFile, next: string | undefined, mode?: number) {
  const { file } = before;
  if (next === undefined) {
    await checkStateFile(before);
    await unlink(file);
    return;
  }
  const tmp = file + "." + randomUUID() + ".tmp";
  let staged: BigIntStats | undefined;
  try {
    {
      await using handle = await open(tmp, "wx", mode);
      staged = await handle.stat({ bigint: true });
      await writeFile(handle, next);
      if (mode !== undefined && process.platform !== "win32") await handle.chmod(mode);
      await handle.sync();
    }
    if (!sameFile(staged, await regularFile(tmp))) throw new Error(tmp + "：临时文件已变化");
    await checkStateFile(before);
    await rename(tmp, file);
  } catch (cause) {
    if (staged) {
      const current = await lstat(tmp, { bigint: true }).catch(absent);
      if (current && sameFile(staged, current)) await unlink(tmp);
    }
    throw cause;
  }
  const written = await regularFile(file);
  if (!sameFile(staged, written)) {
    throw new Error(file + "：发布期间文件已变化，请保留现场并核对声明和锁");
  }
  return written;
}

// 换源还要保留原权限，并在建链后核对实际发布的文件。普通安装沿用原发布方式。
type Publication = { preserveMode: boolean; files: StateFile[] };

async function publish(before: StateFile, next: string, publication?: Publication) {
  const mode = publication?.preserveMode && before.info ? Number(before.info.mode & 0o777n) : undefined;
  const info = await replaceChecked(before, next, mode);
  const written = { file: before.file, text: next, info };
  publication?.files.push(written);
  return async () => { await replaceChecked(written, before.text, mode); };
}

// 锁发布失败时在此恢复声明；发布成功后交给链接操作按相反次序撤销。
export async function saveState(
  manifest: StateFile, next: string | undefined, lock: StateFile, result: string | undefined,
  publication?: Publication,
) {
  await checkStateFile(manifest);
  await checkStateFile(lock);
  const undo: (() => Promise<void>)[] = [];
  if (next !== undefined && next !== manifest.text) undo.push(await publish(manifest, next, publication));
  if (result === undefined || lock.text === result) return undo;
  try {
    undo.push(await publish(lock, result, publication));
    return undo;
  } catch (cause) {
    if (undo.length) {
      try {
        await undo[0]();
      } catch (rollback) {
        const reason = cause instanceof Error ? cause.message : "写锁失败";
        throw new AggregateError([cause, rollback],
          reason + "；" + manifest.file + "：无法恢复原声明，请保留现场并核对清单和 " + lock.file, { cause });
      }
    }
    throw cause;
  }
}
