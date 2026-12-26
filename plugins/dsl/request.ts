import { createExpansion, merge } from "./expansion.ts";
import { asJson, nested, slotsOf } from "@just-run/contracts/bindings";
import { child, object, type Binding, type Json, type Schedule, type Task } from "@just-run/contracts";
import { readRelations, validateRelations, readSchedule } from "@just-run/execution/policy";

// 只读文本时直接使用 /document；本入口还需要执行层提供调度策略。
export { maxDocumentBytes, parseJson, parseRequest } from "./document.ts";

function fields(value: Record<string, Json>, allowed: string[], path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(child(path, key) + "：未知字段");
  }
}

type Slots = ReadonlyMap<string, Pick<Binding, "slots" | "callbacks" | "opaque">>;
type Site = { call?: boolean; opaque?: boolean; children?: Map<string, Site> };

function addPath(root: Site, path: string, kind: "call" | "opaque") {
  let site = root;
  // 保留每段开头的 /，直接匹配 child 生成的转义段；空指针指向根。
  for (const part of path.split(/(?=\/)/)) {
    if (!part) continue;
    const children = site.children ??= new Map<string, Site>();
    let next = children.get(part);
    if (!next) {
      next = {};
      children.set(part, next);
    }
    site = next;
  }
  site[kind] = true;
}

export function expand(request: unknown, registry: Slots): Task[] {
  const { tasks, schedule } = expandRequest(request, registry);
  if (schedule) throw new Error("/schedule：请使用 expandRequest 保留本次调度要求");
  return tasks;
}

// 发送方只检查请求外层，动作、槽位和引用由选定环境按实际绑定解释。
export function requestRoot(request: unknown) {
  const root = asJson(request, "请求");
  if (!object(root)) throw new Error("请求顶层必须是对象");
  if ("scheduler" in root) throw new Error("/scheduler：本地运行不支持指定调度器");
  fields(root, ["defs", "run", "variants", "tasks", "schedule"], "");
  return root;
}

export function expandRequest(request: unknown, registry: Slots, options?: { deferUnknown?: boolean }) {
  return prepareRequest(request, options)(registry);
}

// 补绑只改变槽位解释。固定本次请求的输入、项名和调度要求，首轮即拒绝无效关系。
export function prepareRequest(request: unknown, { deferUnknown = false } = {}) {
  const root = requestRoot(request);
  let schedule: Schedule | undefined;
  if (object(root.schedule) && Object.hasOwn(root.schedule, "relations")) {
    const { relations, ...policy } = root.schedule;
    schedule = { ...readSchedule(policy), relations: readRelations(relations) };
  } else if ("schedule" in root) {
    schedule = readSchedule(root.schedule);
  }
  let unchecked = schedule?.relations;
  return (registry: Slots) => {
    const { ids, ...result } = expandTasks(root, registry, deferUnknown);
    if (unchecked) {
      validateRelations(ids, unchecked);
      unchecked = undefined;
    }
    return { ...result, schedule };
  };
}

function expandTasks(root: Record<string, Json>, registry: Slots, deferUnknown: boolean): {
  kind: "run" | "variants" | "tasks"; tasks: Task[]; ids: Set<string>; pending?: string[];
} {
  // 只为本轮遇到的动作建索引。托管组合下一轮可能已经补齐声明。
  const byAction = new Map<string, Site[]>();
  function site(action: string): Site[] {
    const prior = byAction.get(action);
    if (prior) return prior;
    const binding = registry.get(action);
    if (!binding) return deferUnknown ? [{ opaque: true }] : [];
    const input: Site = {};
    for (const slot of slotsOf(binding)) addPath(input, slot, "call");
    for (const path of binding.opaque ?? []) addPath(input, path, "opaque");
    const result = [input];
    byAction.set(action, result);
    return result;
  }
  const { read, collect, checkUnused } = createExpansion<Site[]>(root, {
    label: "请求",
    descend(parents, key) {
      if (!parents.length) return parents;
      const token = child("", key);
      const next: Site[] = [];
      for (const { children } of parents) {
        if (!children) continue;
        const exact = children.get(token);
        if (exact) next.push(exact);
        // 数组下标可以同时命中精确路径和通配路径。对象中的 * 只是键名。
        const wildcard = typeof key === "number" && children.get("/*");
        if (wildcard) next.push(wildcard);
      }
      return next;
    },
    opaque: sites => sites.some(site => site.opaque),
    call(sites, keys, source) {
      const op = sites.some(site => site.call) && keys.find(key => key.startsWith("$"));
      if (!op) return;
      if (keys.length !== 1 || op === "$") throw new Error(source + "：调用必须是单键 $实例名 对象");
      return site(op.slice(1));
    },
  });

  const ids = new Set<string>();
  function task(id: Json, run: Json, path: string, diff?: Json): Task {
    const location = diff === undefined ? path + "/id" : child("/variants", String(id));
    if (typeof id !== "string" || !id || id !== id.trim()) {
      throw new Error(location + "：任务 id 必须是非空字符串且无首尾空白");
    }
    if (ids.has(id)) throw new Error(location + "：任务 id 重复：" + id);
    ids.add(id);

    if (!object(run) || Object.keys(run).length !== 1) throw new Error(path + "/run：需要单键 $实例名 对象");
    const [op] = Object.keys(run);
    const action = op.slice(1);
    if (!op.startsWith("$") || !action || action !== action.trim() || op === "$ref" || op === "$merge") {
      throw new Error(path + "/run：必须指定 $实例名，不能使用保留名 $ref 或 $merge");
    }
    const inputSite = site(action);
    let input = read(run[op], child(path + "/run", op), inputSite);
    if (diff !== undefined) {
      const patch = read(diff, location, inputSite);
      if (!(input.value instanceof Map)) throw new Error(input.source + "：使用 variants 时模板输入必须是对象");
      if (!(patch.value instanceof Map)) throw new Error(location + "：变体差异必须是对象");
      input = merge(input, patch);
    }

    const sources: Task["sources"] = {};
    return { id, action, input: collect(input, sources), sources };
  }

  let kind: "run" | "variants" | "tasks";
  let tasks: Task[];
  if ("tasks" in root) {
    kind = "tasks";
    if ("run" in root || "variants" in root) throw new Error("/tasks 不能与 run 或 variants 混用");
    if (!Array.isArray(root.tasks) || !root.tasks.length) throw new Error("/tasks：需要非空数组");
    tasks = root.tasks.map((item, i) => {
      const path = child("/tasks", i);
      if (!object(item)) throw new Error(path + "：任务必须是对象");
      fields(item, ["id", "run"], path);
      return task(item.id, item.run, path);
    });
  } else if (!("run" in root)) {
    throw new Error("请求需要 /run 或 /tasks");
  } else if (!("variants" in root)) {
    kind = "run";
    tasks = [task("default", root.run, "")];
  } else {
    kind = "variants";
    if (!object(root.variants) || !Object.keys(root.variants).length) {
      throw new Error("/variants：需要非空具名对象");
    }
    tasks = Object.entries(root.variants).map(([id, diff]) => task(id, root.run, "", diff));
  }

  // 只有合并后仍可达的未知动作才需要下一轮展开。已被变体覆盖的槽位
  // 既不需要加载，也不能让本轮跳过未使用定义的引用和循环检查。
  if (deferUnknown) {
    const pending = new Set<string>();
    function visit(name: string, value?: Json) {
      const binding = registry.get(name);
      if (!binding) pending.add(name);
      else if (value !== undefined) {
        for (const call of nested(binding, value).values()) visit(call.action, call.callback ? undefined : call.input);
      }
    }
    for (const task of tasks) visit(task.action, task.input);
    if (pending.size) return { kind, tasks, ids, pending: [...pending] };
  }
  checkUnused([]);
  return { kind, tasks, ids };
}
