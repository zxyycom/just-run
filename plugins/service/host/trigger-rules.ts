import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { TriggerRecord, TriggerRule } from "@just-run/execution/triggers";
import { asJson, digest } from "@just-run/contracts/json";
import { readAll, type FullManifest } from "@just-run/declarations/manifest";
import type { Quotas } from "@just-run/contracts";
import { object, type Json } from "@just-run/contracts/values";
import { manifestInput } from "../manifest-input.ts";

type When =
  | { kind: "time"; at: number; everyMs?: number; policy: boolean }
  | { kind: "threshold"; source: string; shared: boolean; below: number; reset: number }
  | { kind: "event"; source: string; debounceMs?: number };

export type Rule = {
  name: string; key: string; objects: string[]; actions: string[]; when: When; request: Json;
};

function validName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function validNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length && value.every(validName);
}

function milliseconds(value: unknown, minimum = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}

function threshold(value: Record<string, unknown>): value is { below: number; reset: number } {
  return typeof value.below === "number" && typeof value.reset === "number"
    && Number.isFinite(value.below) && Number.isFinite(value.reset) && value.reset >= value.below;
}

// 授权与退役待办存的是已归一化的条件，不是清单中的 when 写法。
export function isStoredRule(value: unknown): value is Rule {
  if (!object(value) || typeof value.key !== "string" || !/^[a-f0-9]{64}$/.test(value.key)
    || !validName(value.name) || !validNames(value.objects) || !validNames(value.actions)
    || !object(value.request) || !object(value.when)) return false;
  const { when } = value;
  switch (when.kind) {
    case "time":
      return milliseconds(when.at) && typeof when.policy === "boolean"
        && (when.everyMs === undefined || milliseconds(when.everyMs, 1));
    case "event":
      return validName(when.source) && (when.debounceMs === undefined || milliseconds(when.debounceMs));
    case "threshold":
      return validName(when.source) && typeof when.shared === "boolean" && threshold(when);
    default: return false;
  }
}

function name(value: unknown, at: string) {
  if (!validName(value)) throw new Error(at + "：需要非空名称");
  return value;
}

function names(value: unknown, at: string) {
  if (!validNames(value)) throw new Error(at + "：需要不重复的非空名称数组");
  return value;
}

function fields(value: unknown, at: string, ...allowed: string[]): asserts value is Record<string, unknown> {
  if (!object(value)) throw new Error(at + "：需要对象");
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(at + "：未知字段 " + key);
}

function when(value: unknown, grant: unknown, limits: Quotas, at: string): When {
  if (!object(value)) throw new Error(at + "：需要时间、观测或事件来源");
  if ("at" in value) {
    fields(value, at, "at", "every", "policy");
    if (!milliseconds(value.at) || (value.every !== undefined && !milliseconds(value.every, 1))
      || (value.policy !== undefined && value.policy !== true) || grant !== undefined) {
      throw new Error(at + "：时间规则需要 at，可选 every、policy: true，不接受 source");
    }
    return { kind: "time", at: value.at, everyMs: value.every, policy: value.policy === true };
  }
  const source = name(grant, at + " 对应的服务配置 source");
  if ("event" in value) {
    fields(value, at, "event", "debounce");
    if (value.event !== source) throw new Error(at + "：事件来源未授权");
    if (value.debounce !== undefined && !milliseconds(value.debounce)) throw new Error(at + "：debounce 需要非负整数毫秒数");
    return { kind: "event", source, debounceMs: value.debounce };
  }
  const shared = "available" in value;
  const field = shared ? "available" : "source";
  fields(value, at, field, "below", "reset");
  if (value[field] !== source) throw new Error(at + "：观测来源未授权");
  if (shared && !Object.hasOwn(limits, source)) throw new Error(at + "：共享额度不存在");
  if (!threshold(value)) throw new Error(at + "：需要有限数值且 reset >= below");
  return { kind: "threshold", source, shared, below: value.below, reset: value.reset };
}

// 同一条规则经项目接入或管理动作注册，使用相同的条件和动作授权检查。
export function triggerRule(id: string, entry: unknown, allowed: unknown, limits: Quotas, identity: string,
  grant?: { source: unknown; selected: string }): Rule {
  const location = "triggers." + name(id, "规则名");
  fields(entry, location, "objects", "when", "request");
  const actions = names(allowed, location + ".actions").toSorted();
  const objects = names(entry.objects, location + ".objects");
  const raw = entry.when;
  const source = grant ? grant.source : object(raw) ? raw.source ?? raw.available ?? raw.event : undefined;
  const condition = when(raw, source, limits, location + ".when");
  if (!object(entry.request)) throw new Error(location + ".request：需要普通请求");
  const key = digest([id, identity, grant?.selected ?? id, actions, entry]);
  return { name: id, key, objects, actions, when: condition, request: asJson(entry.request, location + ".request") };
}

// 只读取受信服务点名的声明。动作名按服务实例解释，不允许规则注册项目或指定代码路径。
export async function readRules(file: string, selections: unknown, limits: Quotas) {
  const rules = new Map<string, Rule>();
  if (selections === undefined) return rules;
  if (!object(selections)) throw new Error(file + " triggers：需要具名规则表");
  const base = await realpath(dirname(file));
  const manifests = new Map<string, FullManifest>();
  for (const [id, raw] of Object.entries(selections)) {
    const at = file + " triggers." + name(id, "triggers");
    const spec = manifestInput(raw, at);
    fields(spec, at, "manifest", "rule", "actions", "source");
    const manifest = await realpath(resolve(base, name(spec.manifest, at + ".manifest")));
    const selected = name(spec.rule, at + ".rule");
    const definition = manifests.get(manifest) ?? await readAll(manifest);
    manifests.set(manifest, definition);
    const exports = definition.doc.exports;
    const table = object(exports) && exports.triggers;
    const location = manifest + " exports.triggers." + selected;
    if (!object(table) || !Object.hasOwn(table, selected)) throw new Error(location + "：规则不存在");
    const entry = table[selected];
    // 相同清单的相对、绝对及别名路径共用进度；随整个部署目录迁移仍保留相对身份。
    const path = relative(base, manifest).split(sep).join("/");
    const reference = isAbsolute(path) || path.startsWith("../") ? path : "./" + path;
    const rule = triggerRule(id, entry, spec.actions, limits, reference, { source: spec.source, selected });
    rules.set(rule.key, rule);
  }
  return rules;
}

export function conditions({ key: rule, objects, when }: Rule): TriggerRule[] {
  return objects.map(object => {
    switch (when.kind) {
      case "time": return { rule, object, kind: when.kind, at: when.at, everyMs: when.everyMs };
      case "threshold": return { rule, object, kind: when.kind, below: when.below, reset: when.reset };
      case "event": return { rule, object, kind: when.kind, debounceMs: when.debounceMs };
    }
  });
}

// 整值替换，不拼接字符串、不改键。替换后仍走普通请求的展开、授权和预检。
export function requestFor(request: Json, record: TriggerRecord, value?: number): Json {
  function fill(input: Json): Json {
    if (input === "$trigger.object") return record.object;
    if (input === "$trigger.round") return record.occurrence;
    if (input === "$trigger.at") return record.at;
    if (input === "$trigger.value") {
      if (value === undefined) throw new Error("只有阈值规则可用 $trigger.value");
      return value;
    }
    if (Array.isArray(input)) return input.map(fill);
    if (object(input)) return Object.fromEntries(Object.entries(input).map(([key, item]) => [key, fill(item)]));
    return input;
  }
  return fill(request);
}
