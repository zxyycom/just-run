import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { TriggerRecord, TriggerRule } from "../vendor/scheduler-core/src/triggers.ts";
import { digest } from "./bindings.ts";
import { readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { isStringArray, object, type Json, type Quotas } from "./model.ts";

type When =
  | { kind: "time"; at: number; everyMs?: number; policy: boolean }
  | { kind: "threshold"; source: string; shared: boolean; below: number; reset: number }
  | { kind: "event"; source: string; debounceMs?: number };

export type Rule = {
  name: string; key: string; objects: string[]; actions: string[]; when: When; request: Json;
};

function name(value: unknown, at: string) {
  if (typeof value !== "string" || !value || value.trim() !== value) throw new Error(at + "：需要非空名称");
  return value;
}

function names(value: unknown, at: string) {
  if (!isStringArray(value) || !value.length || new Set(value).size !== value.length) {
    throw new Error(at + "：需要不重复的非空名称数组");
  }
  return value.map(entry => name(entry, at));
}

function fields(value: unknown, at: string, ...allowed: string[]): asserts value is Record<string, unknown> {
  if (!object(value)) throw new Error(at + "：需要对象");
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(at + "：未知字段 " + key);
}

function when(value: unknown, grant: unknown, limits: Quotas, at: string): When {
  if (!object(value)) throw new Error(at + "：需要时间、观测或事件来源");
  if ("at" in value) {
    fields(value, at, "at", "every", "policy");
    if (typeof value.at !== "number" || (value.every !== undefined && typeof value.every !== "number")
      || (value.policy !== undefined && value.policy !== true) || grant !== undefined) {
      throw new Error(at + "：时间规则需要 at，可选 every、policy: true，不接受 source");
    }
    return { kind: "time", at: value.at, everyMs: value.every, policy: value.policy === true };
  }
  const source = name(grant, at + " 对应的服务配置 source");
  if ("event" in value) {
    fields(value, at, "event", "debounce");
    if (value.event !== source) throw new Error(at + "：事件来源未授权");
    if (value.debounce !== undefined && typeof value.debounce !== "number") throw new Error(at + "：debounce 需要毫秒数");
    return { kind: "event", source, debounceMs: value.debounce };
  }
  const shared = "available" in value;
  const field = shared ? "available" : "source";
  fields(value, at, field, "below", "reset");
  if (value[field] !== source) throw new Error(at + "：观测来源未授权");
  if (shared && !Object.hasOwn(limits, source)) throw new Error(at + "：共享额度不存在");
  if (typeof value.below !== "number" || typeof value.reset !== "number") throw new Error(at + "：需要 below 和 reset 数值");
  return { kind: "threshold", source, shared, below: value.below, reset: value.reset };
}

// 只读取受信服务点名的声明。动作名按服务实例解释，不允许规则注册项目或指定代码路径。
export async function readRules(file: string, selections: unknown, limits: Quotas) {
  const rules = new Map<string, Rule>();
  if (selections === undefined) return rules;
  if (!object(selections)) throw new Error(file + " triggers：需要具名规则表");
  const base = await realpath(dirname(file));
  const projects = new Map<string, ProjectDefinition>();
  for (const [id, spec] of Object.entries(selections)) {
    const at = file + " triggers." + name(id, "triggers");
    fields(spec, at, "project", "rule", "actions", "source");
    const project = await realpath(resolve(base, name(spec.project, at + ".project")));
    const selected = name(spec.rule, at + ".rule");
    const actions = names(spec.actions, at + ".actions").sort();
    const definition = projects.get(project) ?? await readProjectDefinition(project);
    projects.set(project, definition);
    const exports = definition.doc.exports;
    const table = object(exports) && exports.triggers;
    const location = project + " exports.triggers." + selected;
    if (!object(table) || !Object.hasOwn(table, selected)) throw new Error(location + "：规则不存在");
    const entry = table[selected];
    fields(entry, location, "objects", "when", "request");
    const objects = names(entry.objects, location + ".objects");
    const condition = when(entry.when, spec.source, limits, location + ".when");
    if (!object(entry.request)) throw new Error(location + ".request：需要普通请求");
    // 相同清单的相对、绝对及别名路径共用进度；随整个部署目录迁移仍保留相对身份。
    const path = relative(base, project).split(sep).join("/");
    const reference = isAbsolute(path) || path.startsWith("../") ? path : "./" + path;
    const key = digest([id, reference, selected, actions, entry]);
    rules.set(key, { name: id, key, objects, actions, when: condition, request: entry.request });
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
