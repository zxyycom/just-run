import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";
import { asJson } from "./bindings.ts";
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

function parseYaml(text: string): unknown {
  const doc = parseDocument(text, {
    prettyErrors: false, schema: "core", resolveKnownTags: false, uniqueKeys: false,
  });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem?.code === "MULTIPLE_DOCS") throw new Error("YAML 请求只允许单个文档");
  if (problem) throw new Error("YAML 位置 " + problem.pos[0] + "：语法或标签无效");
  if (!doc.contents || doc.directives.yaml.version !== "1.2") throw new Error("需要一份 YAML 1.2 文档");

  visit(doc, {
    Node(_, node) {
      if (isAlias(node) || node.anchor || node.tag) throw new Error("YAML 不支持别名、锚点或显式标签");
      if (!isMap(node)) return;
      // 在转成普通对象之前线性检查，避免宽映射逐对比较。
      const names = new Set<string>();
      for (const { key } of node.items) {
        if (!isScalar(key) || typeof key.value !== "string") throw new Error("YAML 对象键必须是字符串");
        if (names.has(key.value)) throw new Error("YAML 位置 " + key.range?.[0] + "：重复键");
        names.add(key.value);
      }
    },
  });
  return doc.toJS({ maxAliasCount: 0 });
}

export function parseRequest(text: string, format: "yaml" | "json"): Json {
  if (Buffer.byteLength(text) > 1024 * 1024) throw new Error("请求文本超过 1 MiB");
  try {
    return asJson(format === "json" ? parseJson(text) : parseYaml(text), "请求");
  } catch (error) {
    if (error instanceof RangeError) throw new Error("请求结构过深或过大");
    throw error;
  }
}

type Part = {
  source: string;
  value: null | boolean | number | string | Part[] | Map<string, Part>;
  call?: boolean;
};

// 每次引用都独立展开，可以直接合入左侧；被替换的值和它的来源一起丢弃。
function merge(left: Part, right: Part): Part {
  if (left.call || right.call || !(left.value instanceof Map && right.value instanceof Map)) return right;
  for (const [key, part] of right.value) {
    const prior = left.value.get(key);
    left.value.set(key, prior ? merge(prior, part) : part);
  }
  return left;
}

function reference(root: Json, ref: Json, at: string) {
  if (typeof ref !== "string" || !(ref === "#" || ref.startsWith("#/"))) {
    throw new Error(at + "：$ref 只接受文档内 # JSON Pointer");
  }
  let source: string;
  try {
    source = decodeURIComponent(ref.slice(1));
  } catch {
    throw new Error(at + "：$ref 百分号编码无效");
  }
  if (/~(?![01])/.test(source)) throw new Error(at + "：$ref 仅支持 ~0 和 ~1 转义");
  let value = root;
  for (const segment of source.split("/").slice(1)) {
    const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(value) && /^(0|[1-9]\d*)$/.test(key) && Object.hasOwn(value, key)) {
      value = value[Number(key)];
    } else if (object(value) && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      throw new Error(at + "：$ref 引用不存在，#" + source);
    }
  }
  return { value, source };
}

// 保留当前层还能匹配的槽位后缀，只有跨数组时 * 才作通配符。
function descend(slots: readonly string[], key: string | number): string[] {
  const token = child("", key);
  const next: string[] = [];
  for (const slot of slots) {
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
    if (key === "scheduler") throw new Error(child(path, key) + "：本地运行不支持指定调度器");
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

type Slots = ReadonlyMap<string, Pick<Binding, "slots">>;

export function expand(request: unknown, registry: Slots): Task[] {
  const { tasks, schedule } = expandRequest(request, registry);
  if (schedule) throw new Error("/schedule：请使用 expandRequest 保留本次调度要求");
  return tasks;
}

export function expandRequest(request: unknown, registry: Slots): { tasks: Task[]; schedule?: Schedule } {
  const root = asJson(request, "请求");
  if (!object(root)) throw new Error("请求顶层必须是对象");
  fields(root, ["defs", "run", "variants", "tasks", "schedule"], "");
  const schedule = "schedule" in root ? readSchedule(root.schedule) : undefined;
  const unused = new Map<Json, string>();
  if ("defs" in root) {
    if (!object(root.defs)) throw new Error("/defs：需要对象");
    for (const [name, value] of Object.entries(root.defs)) {
      if (value !== null && typeof value === "object") unused.set(value, child("/defs", name));
    }
  }

  // 全批次共享预算，重复引用、被覆盖的分支和模板的每次实例化都计入。
  let nodes = 100_000;
  let characters = 16 * 1024 * 1024;
  const resolving = new Set<string>();

  function read(value: Json, source: string, slots: readonly string[], depth = 0): Part {
    unused.delete(value);
    characters -= source.length + (typeof value === "string" ? value.length : 0);
    if (object(value) && typeof value.$ref === "string") characters -= value.$ref.length;
    if (--nodes < 0 || depth > 100 || characters < 0) throw new Error(source + "：请求展开超限");
    if (Array.isArray(value)) {
      return { source, value: value.map((item, i) => read(item, child(source, i), descend(slots, i), depth + 1)) };
    }
    if (!object(value)) return { source, value };

    const keys = Object.keys(value);
    if ("$ref" in value || "$merge" in value) {
      if (keys.length !== 1) throw new Error(source + "：$ref、$merge 不允许同级字段");
      if ("$ref" in value) {
        const target = reference(root, value.$ref, source);
        if (resolving.has(target.source)) throw new Error(source + "：循环引用 #" + target.source);
        resolving.add(target.source);
        const part = read(target.value, target.source, slots, depth + 1);
        resolving.delete(target.source);
        return part;
      }
      const items = value.$merge;
      if (!Array.isArray(items) || !items.length) throw new Error(source + "/$merge：必须是非空数组");
      return items.map((item, i) => read(item, source + "/$merge/" + i, slots, depth + 1)).reduce(merge);
    }

    const op = slots.includes("") && keys.find(key => key.startsWith("$"));
    if (op && (keys.length !== 1 || op === "$")) throw new Error(source + "：调用必须是单键 $实例名 对象");
    const parts = new Map<string, Part>();
    for (const key of keys) {
      const next = op ? registry.get(op.slice(1))?.slots ?? [] : descend(slots, key);
      parts.set(key, read(value[key], child(source, key), next, depth + 1));
    }
    return { source, value: parts, call: !!op };
  }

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
    const slots = registry.get(action)?.slots ?? [];
    let input = read(run[op], child(path + "/run", op), slots);
    if (diff !== undefined) {
      const patch = read(diff, location, slots);
      if (!(input.value instanceof Map)) throw new Error(input.source + "：使用 variants 时模板输入必须是对象");
      if (!(patch.value instanceof Map)) throw new Error(location + "：变体差异必须是对象");
      input = merge(input, patch);
    }

    const sources: Task["sources"] = {};
    function collect(part: Part, at: string): Json {
      characters -= at.length;
      if (characters < 0) throw new Error(part.source + "：请求展开超限");
      sources[at] = part.source;
      const value = part.value;
      if (Array.isArray(value)) return value.map((item, i) => collect(item, child(at, i)));
      if (value instanceof Map) {
        return Object.fromEntries(Array.from(value, ([key, item]) => [key, collect(item, child(at, key))]));
      }
      return value;
    }
    return { id, action, input: collect(input, ""), sources };
  }

  let tasks: Task[];
  if ("tasks" in root) {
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
    tasks = [task("default", root.run, "")];
  } else {
    if (!object(root.variants) || !Object.keys(root.variants).length) {
      throw new Error("/variants：需要非空具名对象，不支持旧版数组");
    }
    tasks = Object.entries(root.variants).map(([id, diff]) => task(id, root.run, "", diff));
  }

  // 未用的定义也须是合法组合，不能藏外部引用或循环；没有调用方时不解释插件名。
  for (const [value, source] of unused) read(value, source, []);
  return { tasks, schedule };
}
