import { createExpansion, merge } from "../plugins/dsl/expansion.ts";
import parseYaml from "../plugins/yaml.ts";
import { asJson, slotsOf } from "./bindings.ts";
import { child, object, type Binding, type Json, type Quotas, type Schedule, type Task } from "./model.ts";

function parseJson(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("请求不是有效的 JSON");
  }

  // 语法由 JSON.parse 检查。只复查对象键，按解码后的名字判重，跳过字符串内的括号。
  const stack: Set<string>[] = [];
  for (const token of text.matchAll(/[{}]|"(?:[^"\\]|\\.)*"\s*:?/g)) {
    const part = token[0];
    if (part === "{") stack.push(new Set());
    else if (part === "}") stack.pop();
    else if (part.endsWith(":")) {
      const keys = stack[stack.length - 1];
      const key: string = JSON.parse(part.slice(0, -1));
      if (keys.has(key)) throw new Error("JSON 位置 " + token.index + "：重复键");
      keys.add(key);
    }
  }
  return value;
}

export const maxDocumentBytes = 1024 * 1024;

export function parseRequest(text: string, format: "yaml" | "json"): Json {
  if (Buffer.byteLength(text) > maxDocumentBytes) throw new Error("请求文本超过 1 MiB");
  try {
    return format === "json" ? asJson(parseJson(text), "请求") : parseYaml(text);
  } catch (error) {
    if (error instanceof RangeError) throw new Error("请求结构过深或过大");
    throw error;
  }
}

// 保留当前层还能匹配的槽位后缀，只有跨数组时 * 才作通配符。
function below(paths: readonly string[], key: string | number): string[] {
  const token = child("", key);
  const next: string[] = [];
  for (const slot of paths) {
    const end = slot.indexOf("/", 1);
    const head = end < 0 ? slot : slot.slice(0, end);
    if (head === token || (typeof key === "number" && head === "/*")) {
      next.push(end < 0 ? "" : slot.slice(end));
    }
  }
  return next;
}

function fields(value: Record<string, Json>, allowed: string[], path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(child(path, key) + "：未知字段");
  }
}

export function readQuotas(value: unknown, path: string, kind: "limits" | "uses"): Quotas {
  if (!object(value)) throw new Error(path + "：需要具名额度对象");
  const minimum = kind === "uses" ? 1 : 0;
  return Object.fromEntries(Object.entries(value).map(([name, amount]) => {
    if (!name || name.trim() !== name) throw new Error(path + "：额度名不能留空或带首尾空白");
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < minimum) {
      throw new Error(child(path, name) + "：需要不小于 " + minimum + " 的安全整数");
    }
    return [name, amount];
  }));
}

function readSchedule(value: Json): Schedule {
  if (!object(value)) throw new Error("/schedule：需要对象");
  fields(value, ["limits", "priority"], "/schedule");
  const schedule: Schedule = {};
  if ("limits" in value) schedule.limits = readQuotas(value.limits, "/schedule/limits", "limits");
  if ("priority" in value) {
    if (typeof value.priority !== "number" || !Number.isSafeInteger(value.priority)) {
      throw new Error("/schedule/priority：需要安全整数");
    }
    schedule.priority = value.priority;
  }
  return schedule;
}

type Slots = ReadonlyMap<string, Pick<Binding, "slots" | "callbacks" | "opaque">>;
type Site = { slots: readonly string[]; opaque?: readonly string[] };

export function expand(request: unknown, registry: Slots): Task[] {
  const { tasks, schedule } = expandRequest(request, registry);
  if (schedule) throw new Error("/schedule：请使用 expandRequest 保留本次调度要求");
  return tasks;
}

export function expandRequest(request: unknown, registry: Slots, { deferUnknown = false } = {}): {
  kind: "run" | "variants" | "tasks"; tasks: Task[]; schedule?: Schedule;
} {
  const root = asJson(request, "请求");
  if (!object(root)) throw new Error("请求顶层必须是对象");
  if ("scheduler" in root) throw new Error("/scheduler：本地运行不支持指定调度器");
  fields(root, ["defs", "run", "variants", "tasks", "schedule"], "");
  const schedule = "schedule" in root ? readSchedule(root.schedule) : undefined;
  // 托管组合逐层查找依赖。声明还没加载时，不能猜测其输入中的引用属于外层。
  let deferred = false;
  function site(action: string): Site {
    const binding = registry.get(action);
    if (!binding && deferUnknown) {
      deferred = true;
      return { slots: [], opaque: [""] };
    }
    return { slots: slotsOf(binding), opaque: binding?.opaque };
  }
  const { read, collect, checkUnused } = createExpansion<Site>(root, {
    label: "请求",
    descend({ slots, opaque }, key) {
      return { slots: below(slots, key), opaque: opaque && below(opaque, key) };
    },
    opaque: site => !!site.opaque?.includes(""),
    call({ slots }, keys, source) {
      const op = slots.includes("") && keys.find(key => key.startsWith("$"));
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

  // 未用的定义也须是合法组合，不能藏外部引用或循环；没有调用方时不解释插件名。
  if (!deferred) checkUnused({ slots: [] });
  return { kind, tasks, schedule };
}
