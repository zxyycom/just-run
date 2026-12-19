import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { link } from "./link.mjs";
import { answer, check, choice, feedback, fields, find, marks, progress, revise, strings, text } from "./model.mjs";
import { addGroups, appendTo, groupKeys, imageStatus } from "./sources.mjs";
import { createMap, load, update } from "./store.mjs";

function request(input) {
  const base = resolve(text(input.baseDir ?? ".", "baseDir", true));
  if (!("request" in input)) {
    const { baseDir, ...data } = input;
    return { data, base };
  }
  fields(input, ["request", "baseDir"], "请求入口");
  const path = text(input.request, "request", true);
  const file = path === "-" ? null : resolve(base, path);
  const raw = readFileSync(file ?? 0, "utf8");
  const doc = parseDocument(raw, { prettyErrors: false, resolveKnownTags: false });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) throw new Error((file ?? "标准输入") + "：YAML/JSON 解析失败 " + problem.code);
  return { data: doc.toJS({ maxAliasCount: 0 }), base: file ? dirname(file) : process.cwd() };
}

// 回调表达式保留 JR 传入的对象身份；普通数据文件不可指定调用目标。
async function withBoard({ board, ...input }, ctx) {
  if ("request" in input && typeof input.request !== "string") {
    const value = ctx?.get ? await ctx.get(input.request) : input.request;
    input.request = typeof value === "string" ? value : value?.request;
  }
  return { ...request(input), callback: board };
}

function existing(input, keys) {
  const { data, base } = request(input);
  fields(data, ["mapFile", "batchId", "version", ...keys], "批次请求");
  const mapFile = realpathSync(resolve(base, text(data.mapFile, "mapFile", true)));
  return { mapFile, data, base };
}

function batchInfo({ doc, state, mapFile }) {
  const warnings = [];
  for (const group of Object.values(state.groups)) {
    for (const [id, item] of Object.entries(group.items)) {
      item.images.forEach((image, index) => {
        const status = imageStatus(image);
        if (status !== "ok") warnings.push({ id, image: index, status });
      });
    }
  }
  return { mapFile, batchId: doc.batchId, ...progress(doc, state), warnings };
}

function groupsOf(state, filter = {}) {
  if (filter.group !== undefined) find(state.groups, filter.group, "题目");
  if (filter.mark !== undefined) choice(filter.mark, marks, "mark");
  if (filter.tag !== undefined) text(filter.tag, "tag", true);
  const ids = filter.ids === undefined ? null : new Set(strings(filter.ids, "ids"));
  check(!ids || ids.size, "ids 至少需要一个候选号");
  const groups = [];
  for (const [id, group] of Object.entries(state.groups)) {
    if (filter.group && id !== filter.group) continue;
    const items = [];
    for (const [id, item] of Object.entries(group.items)) {
      if (ids && !ids.delete(id)) continue;
      if (filter.mark && item.mark !== filter.mark) continue;
      if (filter.tag && !item.tags.includes(filter.tag) && !item.annotations.some(a => a.tags?.includes(filter.tag))) continue;
      const images = item.images.map((image, index) => ({
        id: item.images.length === 1 ? id : id + "-" + (index + 1),
        file: image.file, status: imageStatus(image),
        ...(item.group || item.images.length > 1 ? { group: item.group || id } : {}),
      }));
      items.push({ id, ...item, images });
    }
    groups.push({ ...group, id, answer: answer(group), items });
  }
  if (ids?.size) throw new Error("找不到候选：" + [...ids].join(", "));
  return groups;
}

function originals(groups) {
  const images = groups.flatMap(group => group.items.flatMap(item => item.images));
  return images.filter(image => image.status !== "missing").map(({ status, ...image }) => image);
}

function regions(groups, tag) {
  const selected = [];
  for (const group of groups) for (const item of group.items) {
    for (const [index, a] of item.annotations.entries()) {
      if (a.type === "text" || (tag && !item.tags.includes(tag) && !a.tags?.includes(tag))) continue;
      const image = item.images[a.image];
      if (image.status !== "missing") selected.push({ file: image.file, id: image.id + "-A" + (index + 1), annotation: a });
    }
  }
  if (!selected.length) return [];
  const python = process.env.PICK_BOARD_PYTHON || (process.platform === "win32" ? "python" : "python3");
  try {
    const result = execFileSync(python, ["-B", "-X", "utf8", fileURLToPath(new URL("./regions.py", import.meta.url))], {
      input: JSON.stringify(selected), encoding: "utf8", stdio: "pipe", windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    });
    return JSON.parse(result);
  } catch (error) {
    throw new Error("批注转原图坐标失败，请核对 Python、Pillow 与原图：" + (error.stderr?.trim() || error.message));
  }
}

async function render(batch, callback, ctx, base, options) {
  const images = originals(groupsOf(batch.state, options));
  if (!images.length) return { status: "skipped", reason: "没有可拼版的原件" };
  const outDir = options.outDir === undefined ? join(dirname(batch.mapFile), "board-" + randomUUID())
    : resolve(base, text(options.outDir, "outDir", true));
  check(!existsSync(outDir), "拼板 outDir 已存在，请改用新目录：" + outDir);
  fields(options.options ?? {}, ["preset", "output", "layout", "columns", "per_page", "cost", "context"], "拼板 options");
  const input = { images, preset: "review", ...options.options, label: { content: "id", small: "outside" }, outDir };
  if (!callback) return { status: "ready", input };
  try {
    return await ctx.call(callback, input);
  } catch (error) {
    throw new Error("拼板回调失败：" + error.message + "；保留映射，可用 board 重试：" + batch.mapFile);
  }
}

export async function create(input, ctx) {
  const { data, base, callback } = await withBoard(input, ctx);
  fields(data, data?.groups !== undefined ? ["title", "groups", "outDir"] : [...groupKeys, "outDir"], "创建");
  const { outDir, ...spec } = data;
  const initial = { title: text(data.title ?? "评选", "title"), note: "", completedVersion: null, groups: {} };
  addGroups(initial, "groups" in data ? data.groups : [spec], base);
  const batch = createMap(initial, base, outDir);
  const info = { ...batchInfo(batch), ...await link(batch) };
  const board = callback ? await render(batch, callback, ctx, base, {}) :
    { status: "skipped", reason: "未指定拼板回调，网页可独立评选" };
  return { ...info, board };
}

export async function open(input) {
  const { mapFile, data } = existing(input, []);
  const batch = load(mapFile, data);
  return { ...batchInfo(batch), ...await link(batch) };
}

export async function append(input) {
  const { mapFile, data, base } = existing(input, ["group", "items", "groups", "updates"]);
  return batchInfo(await update(mapFile, data, doc => revise(doc, "agent", state => appendTo(state, data, base))));
}

export async function complete(input) {
  const { mapFile, data } = existing(input, []);
  check(Number.isSafeInteger(data.version), "请先 read 核对已保存的 version，再确认完成");
  return batchInfo(await update(mapFile, data, doc => feedback(doc, [{ complete: true }])));
}

const filters = ["group", "ids", "mark", "tag"];

export function read(input) {
  const { mapFile, data } = existing(input, ["view", ...filters]);
  const batch = load(mapFile, data);
  const filtered = filters.some(key => key in data);
  const view = choice(data.view ?? (filtered ? "merged" : "diff"), ["diff", "merged", "images", "regions"], "view");
  check(!filtered || view !== "diff", "完整差异不可筛选，请改用 merged");
  const groups = groupsOf(batch.state, data);
  if (view === "images") return originals(groups);
  if (view === "regions") return regions(groups, data.tag);
  const info = { ...batchInfo(batch), title: batch.state.title, note: batch.state.note };
  if (view === "merged") return { ...info, groups };
  return {
    ...info, diff: batch.doc.diff,
    groups: groups.map(({ id, answer, noneOf, rank, items }) => ({
      id, answer, noneOf, rank, items: items.map(({ id, mark }) => ({ id, mark })),
    })),
  };
}

export async function board(input, ctx) {
  const { data, base, callback } = await withBoard(input, ctx);
  fields(data, ["mapFile", "batchId", "version", "outDir", "options", ...filters], "拼板");
  const mapFile = realpathSync(resolve(base, text(data.mapFile, "mapFile", true)));
  const batch = load(mapFile, data);
  return { ...batchInfo(batch), board: await render(batch, callback, ctx, base, data) };
}
