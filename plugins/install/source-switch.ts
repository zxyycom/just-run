import { hash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { checkReleaseActions } from "@just-run/actions/read";
import { checkName, isStringArray, moduleParts, object, plainObject, text } from "@just-run/contracts";
import { digest } from "@just-run/contracts/json";
import { parseRequest } from "@just-run/dsl/document";
import { absent, checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { address, sameLocation } from "@just-run/paths/location";
import {
  cachedManifestPin, compatible, directory, localized, matches, materialize, relativePin,
} from "@just-run/sources/cache";
import { readDependencies } from "@just-run/sources/dependencies";
import { localManifest } from "@just-run/sources/project";
import { dependencyRef, isManifestAddress, isPackageRef, registryName, type DependencyRef } from "@just-run/sources/references";
import { exactVersion, locked, manifestLocation, release, satisfies, type Pin, type Pins } from "@just-run/sources/release";
import { namedRelease } from "@just-run/sources/sources";
import { readStateFile, type StateFile } from "./state.ts";

const fields = ["alias", "prepare", "source", "candidate", "rollback", "confirm", "projects"] as const;
export type SwitchArgs = Partial<Record<typeof fields[number], unknown>>;

// 在第一次等待前固定别名、目标和核对范围。准备是唯一可以读取发行源的分支。
export function switchRequest(input: SwitchArgs) {
  if (!plainObject(input)) throw new Error("switch-source 需要参数对象");
  for (const key of Object.keys(input)) {
    if (!fields.some(field => field === key)) throw new Error("switch-source 不支持字段 " + key);
  }
  const { alias, prepare, source, candidate, rollback, confirm, projects = [] } = input;
  checkName(alias, "全局依赖别名");
  if ([prepare, candidate, rollback].filter(item => item !== undefined).length !== 1) {
    throw new Error("请指定 --prepare 获取候选，或用 --candidate 或 --rollback 只读预览");
  }
  if (!isStringArray(projects)) throw new Error("projects 需要项目目录数组");
  if (prepare !== undefined) {
    if (confirm !== undefined || projects.length) throw new Error("--prepare 只准备候选，不能同时预览或确认");
    const target = text(prepare, "--prepare");
    if (source !== undefined) {
      const [name, version, ...rest] = target.split("@");
      if (rest.length || version !== undefined && !exactVersion(version)) throw new Error("--prepare 需要发行名或发行名@精确版本");
      const ref = { release: registryName(name, "发行名"), source: registryName(source, "--source"), version };
      return { alias, prepare: ref };
    }
    if (!isManifestAddress(target)) throw new Error("--prepare 需要发行清单地址；按名准备请指定 --source");
    return { alias, prepare: address(resolve("jr.yaml"), target) };
  }
  if (source !== undefined) throw new Error("--source 只用于按名称准备候选");
  const scope = {
    alias, projects: projects.map(path => resolve(text(path, "项目目录"))),
    confirm: confirm === undefined ? undefined : text(confirm, "--confirm"),
  };
  if (candidate !== undefined) return { ...scope, candidate: resolve(text(candidate, "--candidate")) };
  if (typeof rollback !== "string" || !/^[0-9a-f]{64}$/.test(rollback)) throw new Error("--rollback 需要成功换源返回的 rollback 值");
  return { ...scope, rollback };
}

export type SwitchRequest = ReturnType<typeof switchRequest>;

export async function prepareSource(prepare: NonNullable<SwitchRequest["prepare"]>) {
  if (typeof prepare !== "string") return namedRelease(prepare);
  const pin = await release(prepare, prepare);
  if (!pin) throw new Error("请指定带 artifacts 的发行清单，不能用源码目录换源");
  return pin;
}

export function explicitRelease(file: string, alias: string, ref: DependencyRef | undefined, pin: Pin | undefined) {
  if (!ref || isPackageRef(ref) || typeof ref !== "string" && !ref.source
    || !pin || !matches(pin, ref, file) || !compatible(pin, ref)) {
    throw new Error(file + " plugins." + alias + "：需要已指定来源的发行绑定和匹配的 jr.lock，请先核对全局依赖");
  }
  return { pin, ref };
}

// 确认不仅绑定内容。文件被同字节替换、候选缺件、空缺链接被占用也要重新预览。
export function switchEvidence() {
  const seen = new Map<string, string>();
  async function stamp(file: string) {
    const info = await lstat(file, { bigint: true }).catch(absent);
    if (!info) return "";
    const { dev, ino, mode, ctimeNs, mtimeNs, size } = info;
    return [dev, ino, mode, ...(info.isDirectory() ? [] : [ctimeNs, mtimeNs, size])].join(":");
  }
  async function watch(file: string) {
    if (!seen.has(file)) seen.set(file, await stamp(file));
    return !!seen.get(file);
  }
  async function verify(changed?: ReadonlySet<string>) {
    for (const [file, value] of seen) {
      if (changed?.has(file)) continue;
      if (value !== await stamp(file)) throw new Error(file + "：换源核对期间已变化，请重新预览");
    }
  }
  return { watch, verify, fingerprint: () => digest(Object.fromEntries(seen)) };
}

type Watch = ReturnType<typeof switchEvidence>["watch"];

export async function verifyCached(pin: Pin, watch: Watch, repair: string) {
  const nodes = new Map<string, Pin>();
  async function observe(node: Pin) {
    const dir = directory(node);
    if (nodes.has(dir)) return;
    nodes.set(dir, node);
    await watch(dir);
    for (const path of ["jr.yaml", "jr.lock", ...Object.keys(node.artifacts)]) await watch(join(dir, path));
    for (const child of Object.values(node.plugins)) await observe(child);
  }
  await observe(pin);
  // repair 模式只校验已安装的原文和每件制品，不修复或下载。
  await materialize(pin, { repair });
  for (const [dir, node] of nodes) checkReleaseActions(node, dir);
}

export async function preparedSource(file: string, candidate: string, watch: Watch) {
  const root = dirname(file);
  const hint = "无法核对候选来源和导出，请用 --prepare 准备后传入本 Home 返回的 candidate";
  if (!relativeWithin(join(root, "cache"), candidate)) throw new Error(hint);
  await checkDirectory(dirname(candidate), root);
  if (!await watch(candidate) || !await watch(join(dirname(candidate), "jr.lock"))) throw new Error(hint);
  const cached = await cachedManifestPin(candidate);
  if (!cached || !sameLocation(join(directory(cached, root), "jr.yaml"), candidate)) throw new Error(hint);
  // cachedManifestPin 是浏览入口。启用前还要按完整锁规则核对各层动作及契约文件。
  const saved = locked(JSON.stringify(cached), candidate);
  if (!("source" in saved)) throw new Error(hint);
  // 缓存锁使用本机地址。写回使用方时，与普通安装一样还原可搬移的相对地址。
  const path = !isAbsolute(saved.source) ? saved.source : saved.sourceName ? saved.name + "/jr.yaml"
    : relative(root, saved.source).split(sep).join("/");
  const pin = relativePin(saved, path);
  const ref = saved.sourceName ? { release: pin.name, source: saved.sourceName, version: pin.version } : path;
  if (directory(await localized(file, pin)) !== directory(saved)) throw new Error("候选源位置已变化，" + hint);
  return { pin, ref, restore: new Map<string, number>() };
}

function display(source: string) {
  const url = URL.parse(source);
  return url?.protocol === "https:" ? url.origin + url.pathname : source;
}

export function provider(pin: Pin, ref?: DependencyRef) {
  return {
    name: pin.name, version: pin.version, platform: pin.platform, source: display(pin.source),
    sourceName: pin.sourceName ?? null, manifest: display(manifestLocation(pin)), directory: directory(pin),
    ...(ref === undefined ? {} : { constraint: typeof ref === "string" || isPackageRef(ref) ? null : ref.version ?? null }),
    runtime: pin.runtime ?? null, defaultAction: pin.defaultAction ?? null,
  };
}

export function differences(before: Pin, after: Pin, kind: "cli" | "actions") {
  function entry(pin: Pin, name: string) {
    const spec = pin.exports[kind]?.[name];
    if (!spec) return null;
    const module = typeof spec === "string" ? spec : spec.module;
    const { path } = moduleParts(module.replace(/^\.\//, ""), name);
    return { module, sha256: pin.artifacts[path].sha256 };
  }
  const names = new Set([...Object.keys(before.exports[kind] ?? {}), ...Object.keys(after.exports[kind] ?? {})]);
  return [...names].sort().map(name => {
    const from = entry(before, name), to = entry(after, name);
    return { name, change: !from ? "added" : !to ? "removed" : "provider", before: from, after: to };
  });
}

// 只比较项目自己的声明和锁。runtime 需要 JR 宿主，普通工具的版号不能代替它。
export async function projectImpact(root: string, project: string, before: Pin, after: Pin, watch: Watch) {
  await watch(project);
  const file = await localManifest(join(project, "jr.yaml"), root);
  if (!file) throw new Error(project + "：项目目录不能指向全局环境");
  const lock = join(dirname(file), "jr.lock");
  await watch(dirname(file));
  await watch(file);
  await watch(lock);
  function runtime(required?: string) {
    function check(pin: Pin) {
      if (!required || pin.name !== "just-run" || !pin.exports.cli?.jr) return "unknown";
      return required === pin.version ? "match" : "conflict";
    }
    return { required: required ?? null, before: check(before), after: check(after) };
  }
  const manifest = await readStateFile(file);
  const saved = await readStateFile(lock);
  const evidence = digest([manifest.text, saved.text]);
  try {
    if (!manifest.text) throw new Error("缺少 jr.yaml");
    const doc = await readDependencies(file, parseRequest(manifest.text, "yaml"));
    // 坏锁不能抹掉根清单中已经可判定的宿主冲突；它只影响对锁定提供方的判断。
    let pins: Pins | undefined;
    if (saved.text !== undefined) {
      try {
        const parsed = locked(saved.text, lock, "browse");
        if (!("source" in parsed)) pins = parsed.plugins;
      } catch { /* 无法用这份锁证明来源和版本。 */ }
    }
    const providers = Object.entries(doc.refs).map(([alias, ref]) => {
      const pin = pins?.[alias];
      const status = !pin ? "unknown" : matches(pin, ref, file) && compatible(pin, ref) ? "match" : "conflict";
      const named = typeof ref !== "string" && !isPackageRef(ref) ? ref : undefined;
      function check(target: Pin) {
        if (!named?.version || named.release !== target.name) return "unknown";
        return satisfies(target.version, named.version) ? "match" : "conflict";
      }
      return {
        alias, status, name: pin?.name ?? named?.release ?? null, version: pin?.version ?? null,
        source: pin ? pin.sourceName ?? display(pin.source) : null,
        constraint: { required: named?.version ?? null, before: check(before), after: check(after) },
        runtime: runtime(status === "match" ? pin?.runtime : undefined),
      };
    });
    const lockStatus = pins ? "present" : saved.text === undefined ? "absent" : "unknown";
    return { project, file, lock, evidence, status: "declared", lockStatus, runtime: runtime(doc.runtime), providers };
  } catch {
    return { project, file, lock, evidence, status: "unknown", reason: "请核对项目 jr.yaml 和 jr.lock，无法确认版本要求或提供方" };
  }
}

type OriginalLink = { name: string; file: string; body: string; mode: number };

function copy(state: StateFile) {
  return { text: state.text, mode: state.info && Number(state.info.mode & 0o777n) };
}

// 先封存原文，再撤链。只有发布和复核均完成的记录才可用作反向操作的输入。
export async function recoveryRecord(root: string, alias: string, manifest: StateFile, lock: StateFile,
  ref: DependencyRef, before: Pin, after: Pin, links: OriginalLink[], token: string) {
  const dir = join(root, "source-switches");
  await checkDirectory(dir, root);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const data = JSON.stringify({
    id: randomUUID(), root, alias, token, manifest: copy(manifest), lock: copy(lock), ref,
    before: directory(before), after: directory(after), links,
  });
  const rollback = hash("sha256", data);
  const backup = join(dir, rollback + ".json");
  await writeFile(backup, data, { flag: "wx", flush: true, mode: 0o600 });
  const complete = async () => {
    await checkDirectory(dir, root);
    if (!await regularFile(backup) || await readFile(backup, "utf8") !== data) throw new Error(backup + "：换源备份已变化");
    await writeFile(backup + ".done", rollback, { flag: "wx", flush: true, mode: 0o600 });
  };
  return { rollback, backup, complete };
}

export async function reverseSource(file: string, alias: string, current: Pin, rollback: string, watch: Watch) {
  const root = dirname(file);
  const backup = join(root, "source-switches", rollback + ".json");
  await checkDirectory(dirname(backup), root);
  await watch(backup);
  await watch(backup + ".done");
  const data = (await readStateFile(backup)).text;
  if (!data || hash("sha256", data) !== rollback || (await readStateFile(backup + ".done")).text !== rollback) {
    throw new Error(backup + "：缺少完整换源记录，请保留现场并核对原件");
  }
  const record: unknown = JSON.parse(data);
  if (!object(record) || record.root !== root || record.alias !== alias || record.after !== directory(current)
    || !object(record.lock) || typeof record.lock.text !== "string" || !Array.isArray(record.links)) {
    throw new Error("当前 Home、别名或发行绑定与换源记录不符，请核对来源和版本");
  }
  const saved = locked(record.lock.text, backup).plugins[alias];
  const { pin, ref } = explicitRelease(file, alias, dependencyRef(record.ref, "原绑定", true, alias), saved);
  if (directory(await localized(file, pin)) !== record.before) throw new Error("原来源位置已变化，请核对换源记录和制品");
  const restore = new Map<string, number>();
  for (const link of record.links) {
    if (!object(link) || typeof link.name !== "string" || !Object.hasOwn(pin.exports.cli ?? {}, link.name)
      || typeof link.mode !== "number" || !Number.isInteger(link.mode) || link.mode < 0 || link.mode > 0o777) {
      throw new Error(backup + "：原链接与发行锁不符");
    }
    // 只补回上次因导出消失而撤下的直链。仍导出的命令按当前部署核对，尊重后来的 unlink。
    if (!Object.hasOwn(current.exports.cli ?? {}, link.name)) restore.set(link.name, link.mode);
  }
  return { pin, ref, restore };
}
