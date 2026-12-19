import { isDeepStrictEqual } from "node:util";

export function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

export function fields(input, allowed, name) {
  check(input && typeof input === "object" && !Array.isArray(input), name + " 必须是对象");
  for (const key of Object.keys(input)) check(allowed.includes(key), name + " 不支持字段 " + key);
}

export function text(value, name, nonempty = false) {
  check(typeof value === "string" && (!nonempty || value.trim()), name + " 需要" + (nonempty ? "非空" : "") + "字符串");
  return value;
}

export function choice(value, options, name) {
  check(options.includes(value), name + " 请选择 " + options.join(" / "));
  return value;
}

export function strings(values, name) {
  check(Array.isArray(values) && new Set(values).size === values.length, name + " 需要无重复的数组");
  return values.map(value => text(value, name, true));
}

export function find(entries, id, kind) {
  check(typeof id === "string" && Object.hasOwn(entries, id), "找不到" + kind + "：" + id);
  return entries[id];
}

export function nextNumber(state) {
  return Object.values(state.groups).reduce((n, group) => n + Object.keys(group.items).length, 1);
}

export const code = (prefix, n) => prefix + String(n).padStart(2, "0");
export const marks = ["pending", "primary", "shortlist", "rejected"];

export function checkContent(mode, item) {
  // 用户改稿可撤回，原文和当前展示内容都必须在未揭晓时可见。
  if (item.images.length || (mode === "open" && item.title.trim())) return;
  check(item.body.trim() && (item.edit ?? item.body).trim(),
    mode === "blind" ? "盲选隐藏标题，请提供非空的公开正文或图片" : "候选至少提供正文、标题或图片");
}

export function candidate(mode, { title = "", body = "", ai = "", source = "", editable, images = [], custom = false }) {
  check(typeof editable === "boolean", "editable 需要布尔值");
  const item = {
    title: text(title, "title"), body: text(body, "body"), ai: text(ai, "ai"), source: text(source, "source"),
    group: "", images,
    editable, custom, mark: "pending", note: "", tags: [], edit: null, annotations: [],
  };
  checkContent(mode, item);
  return item;
}

// 只有题目表、候选表按标识合并，排序、批注等列表整体替换。
function overlay(target, patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (key === "groups" || key === "items") {
      for (const [id, fields] of Object.entries(value)) {
        check((key === "groups" ? /^G\d+$/ : /^M\d+$/).test(id), "无效映射标识");
        if (Object.hasOwn(target[key], id)) overlay(target[key][id], fields);
        else target[key][id] = structuredClone(fields);
      }
    } else {
      check(Object.hasOwn(target, key), "映射中有未知字段 " + key);
      target[key] = structuredClone(value);
    }
  }
}

// 写入时保留本段起点，用于计算同一方的净变化；读取只需要最终状态。
export function merged(doc, writingAs) {
  const state = structuredClone(doc.initial);
  const last = doc.diff.at(-1);
  let base;
  for (const segment of doc.diff) {
    const { by, ...patch } = segment;
    choice(by, ["user", "agent"], "by");
    if (segment === last && by === writingAs) base = structuredClone(state);
    overlay(state, patch);
  }
  return { state, base };
}

function difference(base, result) {
  const delta = {};
  for (const [key, value] of Object.entries(result)) {
    if (key === "groups" || key === "items") {
      const changes = {};
      for (const [id, entry] of Object.entries(value)) {
        const change = base[key][id] ? difference(base[key][id], entry) : entry;
        if (Object.keys(change).length) changes[id] = change;
      }
      if (Object.keys(changes).length) delta[key] = changes;
    } else if (!isDeepStrictEqual(value, base[key])) delta[key] = value;
  }
  return delta;
}

export function revise({ doc, state, base }, by, change) {
  const split = base ? doc.diff.length - 1 : doc.diff.length;
  const start = base ?? structuredClone(state);
  change(state, doc.version);
  const delta = difference(start, state);
  const tail = Object.keys(delta).length ? [{ by, ...delta }] : [];
  if (!isDeepStrictEqual(tail, doc.diff.slice(split))) {
    doc.diff.splice(split, Infinity, ...tail);
    doc.version++;
  }
}

export function progress(doc, state) {
  const { completedVersion } = state;
  return {
    version: doc.version, completedVersion,
    status: completedVersion === null ? "draft" : completedVersion === doc.version ? "completed" : "modified",
  };
}

export function answer(group) {
  const entries = Object.entries(group.items);
  const none = new Set(group.noneOf);
  if (none.size === entries.length) return "none";
  return entries.some(([id, item]) => !none.has(id) && item.mark !== "pending") ? "answered" : "unanswered";
}

const annotationFields = {
  text: ["quote", "start", "end", "before", "after"],
  point: ["image", "x", "y"],
  rect: ["image", "x", "y", "w", "h"],
};
const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;

function annotations(list, item) {
  check(Array.isArray(list), "annotations 需要数组");
  const ids = new Set();
  for (const a of list) {
    const type = choice(a?.type, Object.keys(annotationFields), "批注 type");
    fields(a, ["type", "id", "note", "tags", ...annotationFields[type]], "批注");
    check(!ids.has(text(a.id, "批注 id", true)), "批注 id 重复");
    ids.add(a.id);
    text(a.note, "批注 note");
    if ("tags" in a) strings(a.tags, "批注 tags");
    if (type === "text") {
      text(a.quote, "quote", true);
      text(a.before, "before");
      text(a.after, "after");
      check(Number.isSafeInteger(a.start) && Number.isSafeInteger(a.end) && a.start >= 0 && a.end > a.start, "文字选区无效");
    } else {
      check(Number.isInteger(a.image) && item.images[a.image], "批注图片序号无效");
      check(unit(a.x) && unit(a.y), "点位须在原图 0–1 范围");
      if (type === "rect") check(unit(a.w) && unit(a.h) && a.w > 0 && a.h > 0 &&
        a.x + a.w <= 1 + Number.EPSILON && a.y + a.h <= 1 + Number.EPSILON, "批注框为空或越界");
    }
  }
  return list;
}

function editItem(group, change) {
  fields(change, ["group", "item", "mark", "note", "tags", "edit", "annotations"], "候选改动");
  const item = find(group.items, change.item, "候选");
  if ("mark" in change) {
    check(group.select !== "rank", "排序题请使用 rank");
    const mark = choice(change.mark, group.select === "mark" ? marks : ["primary", "pending"], "mark");
    if (mark === "primary" && group.select === "one") {
      for (const other of Object.values(group.items)) if (other.mark === "primary") other.mark = "pending";
    }
    group.noneOf = group.noneOf.filter(id => id !== change.item);
    item.mark = mark;
  }
  if ("note" in change) item.note = text(change.note, "note");
  if ("tags" in change) item.tags = strings(change.tags, "tags");
  if ("annotations" in change) item.annotations = annotations(change.annotations, item);
  if ("edit" in change) {
    check(item.editable, "此候选未开放改写");
    item.edit = change.edit === null ? null : text(change.edit, "edit");
    checkContent(group.mode, item);
  }
}

function editGroup(state, change) {
  const group = find(state.groups, change.group, "题目");
  if ("item" in change) return editItem(group, change);
  fields(change, ["group", "none", "rank", "add", "note"], "题目改动");
  check(["none", "rank", "add"].filter(key => key in change).length <= 1, "否决、排序、自填需分条保存");
  if ("note" in change) group.note = text(change.note, "note");
  if ("add" in change) {
    check(group.custom, "此题未开放自填");
    fields(change.add, ["title", "body"], "自填候选");
    group.items[code("M", nextNumber(state))] = candidate(group.mode, { ...change.add, custom: true, editable: true });
  }
  if ("none" in change) {
    check(typeof change.none === "boolean", "none 需要布尔值");
    if (change.none) {
      group.noneOf = Object.keys(group.items);
      group.rank = [];
      for (const item of Object.values(group.items)) item.mark = "rejected";
    } else {
      for (const id of group.noneOf) group.items[id].mark = "pending";
      group.noneOf = [];
    }
  }
  if ("rank" in change) {
    check(group.select === "rank", "非排序题不可设置 rank");
    const rank = strings(change.rank, "rank");
    for (const id of group.rank) group.items[id].mark = "pending";
    for (const id of rank) find(group.items, id, "排序项").mark = "primary";
    const ranked = new Set(rank);
    group.noneOf = group.noneOf.filter(id => !ranked.has(id));
    group.rank = rank;
  }
}

export function feedback(state, version, changes) {
  check(Array.isArray(changes) && changes.length, "changes 需要非空数组");
  for (const [index, change] of changes.entries()) {
    if (change && Object.hasOwn(change, "group")) editGroup(state, change);
    else if (change?.complete === true) {
      fields(change, ["complete"], "完成确认");
      check(index === changes.length - 1, "请在最后一条改动确认完成");
      if (index || state.completedVersion !== version) state.completedVersion = version + 1;
    } else {
      fields(change, ["note"], "整批改动");
      state.note = text(change.note, "note");
    }
  }
}
