import { createSettings } from "@just-run/settings";
import options from "./options.json" with { type: "json" };
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { link } from "./link.mjs";
import { answer, candidate, check, choice, feedback, fields, find, marks, progress, strings, text } from "./model.mjs";
import { addGroups, appendTo, checkMinimums, imageInfo } from "./sources.mjs";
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
async function withBoard({ board, options: supplied, ...input }, ctx) {
  ctx?.signal?.throwIfAborted();
  if ("request" in input && typeof input.request !== "string") {
    const value = ctx?.get ? await ctx.get(input.request) : input.request;
    ctx?.signal?.throwIfAborted();
    input.request = typeof value === "string" ? value : value?.request;
  }
  const { data: raw, base } = request(input);
  check(raw && typeof raw === "object" && !Array.isArray(raw), "请求内容必须是对象");
  check(supplied === undefined || !("options" in raw), "拼板 options 请只在请求文件或调用处写一次");
  const { options = supplied, ...data } = raw;
  if (options !== undefined) {
    fields(options, ["preset", "output", "layout", "columns", "per_page", "cost", "context",
      "min_image_edge", "min_scale"], "拼板 options");
    checkMinimums(options);
    if ("preset" in options) {
      const names = Array.isArray(options.preset) ? options.preset : [options.preset];
      check(names.length, "options.preset 需要预设名或非空列表");
      for (const name of names) text(name, "options.preset", true);
    }
  }
  return { data, base, options, callback: board };
}

function existing(parsed, keys = []) {
  const { data, base } = parsed;
  fields(data, ["mapFile", "batchId", "version", ...keys], "批次请求");
  const mapFile = realpathSync(resolve(base, text(data.mapFile, "mapFile", true)));
  return { ...parsed, mapFile };
}

const filters = ["group", "ids", "mark", "tag"];

function selectItems(state, { group: groupId, mark, tag, ids }) {
  if (groupId !== undefined) find(state.groups, groupId, "题目");
  if (mark !== undefined) choice(mark, marks, "mark");
  if (tag !== undefined) text(tag, "tag", true);
  const remaining = ids === undefined ? null : new Set(strings(ids, "ids"));
  check(!remaining || remaining.size, "ids 至少需要一个候选号");
  const matches = new Set();
  for (const [key, group] of Object.entries(state.groups)) {
    if (groupId && groupId !== key) continue;
    for (const [id, item] of Object.entries(group.items)) {
      if (remaining && !remaining.delete(id)) continue;
      if (mark && item.mark !== mark) continue;
      if (tag && !item.tags.includes(tag) && !item.annotations.some(a => a.tags?.includes(tag))) continue;
      matches.add(id);
    }
  }
  if (remaining?.size) throw new Error("找不到候选：" + [...remaining].join(", "));
  return matches;
}

function previousItems(from, base) {
  const { mapFile } = existing({ data: from, base }, [...filters, "keepNotes"]);
  const { doc, state } = load(mapFile, from);
  const groups = Object.keys(state.groups);
  check(from.group !== undefined || groups.length === 1, "旧批次有多道题，请用 from.group 指定题号");
  const { group = groups[0] } = from;
  check(from.keepNotes === undefined || typeof from.keepNotes === "boolean", "from.keepNotes 需要布尔值");
  const mark = ["ids", "tag", "mark"].some(key => key in from) ? from.mark : "shortlist";
  const matches = selectItems(state, { ...from, group, mark });
  check(matches.size, "from 未选中旧候选，请核对题号和筛选条件");
  const source = state.groups[group];
  const items = [];
  for (const id of matches) {
    const old = source.items[id];
    // 只取本次展示内容及原始文件戳。旧意见不写入新一轮的公开反馈或可揭晓的初评。
    const item = candidate("blind", {
      title: old.title, source: old.source, body: old.edit ?? old.body, images: old.images, editable: old.editable,
    });
    item.group = old.group;
    item.previous = { batchId: doc.batchId, version: doc.version, group, id };
    if (from.keepNotes) {
      const { note, ai, tags, annotations } = old;
      Object.assign(item.previous, { note, ai, tags, annotations });
    }
    items.push(item);
  }
  return { group: source, items };
}

function inspectImage(item, id, index, warnings) {
  const image = item.images[index];
  const { status } = imageInfo(image);
  if (status !== "ok") warnings.push({ id, image: index, status });
  const imageId = item.images.length === 1 ? id : id + "-" + (index + 1);
  const result = { id: imageId, file: image.file, status };
  if (image.min_image_edge !== undefined) result.min_image_edge = image.min_image_edge;
  if (image.min_scale !== undefined) result.min_scale = image.min_scale;
  return result;
}

// 只检查命中批注的图片。同图多条批注只报一次，跳过缺图后仍沿用原始序号。
function collectRegions(item, id, tag, warnings, regions) {
  const images = new Map();
  for (const [index, a] of item.annotations.entries()) {
    if (a.type === "text" || (tag && !item.tags.includes(tag) && !a.tags?.includes(tag))) continue;
    if (!images.has(a.image)) images.set(a.image, inspectImage(item, id, a.image, warnings));
    const { status, ...image } = images.get(a.image);
    if (status === "missing") continue;
    const { type, x, y, w, h } = a;
    regions.push({ ...image, id: image.id + "-A" + (index + 1), annotation: { type, x, y, w, h } });
  }
}

// 普通读回保留整批告警；图片视图只报告本次命中的原件。
function inspect({ doc, state, mapFile }, filter) {
  const matches = filter && selectItems(state, filter);
  const imagesOnly = filter?.view === "images" || filter?.view === "regions";
  const warnings = [];
  const groups = [];
  const regions = [];
  for (const [key, group] of Object.entries(state.groups)) {
    const included = filter && (!filter.group || filter.group === key);
    if (imagesOnly && !included) continue;
    const items = [];
    for (const [id, item] of Object.entries(group.items)) {
      const selected = matches?.has(id);
      if (!selected && imagesOnly) continue;
      if (filter?.view === "regions") {
        collectRegions(item, id, filter.tag, warnings, regions);
        continue;
      }
      const images = item.images.map((_, index) => inspectImage(item, id, index, warnings));
      if (!selected) continue;
      const pair = item.group || (item.images.length > 1 ? id : "");
      if (pair) for (const image of images) image.group = pair;
      items.push({ id, ...item, images });
    }
    if (included && filter.view !== "regions") groups.push({ ...group, id: key, answer: answer(group), items });
  }
  const info = { mapFile, batchId: doc.batchId, ...progress(doc, state), warnings };
  return { info, groups, regions };
}

function originals(groups) {
  const images = groups.flatMap(group => group.items.flatMap(item => item.images));
  return images.filter(image => image.status !== "missing").map(({ status, ...image }) => image);
}

async function projectRegions(selected, pointSize, signal) {
  signal?.throwIfAborted();
  if (!selected.length) return [];
  const { values } = await createSettings(options.settings).resolve("python");
  signal?.throwIfAborted();
  const python = values.python || (process.platform === "win32" ? "python" : "python3");
  const args = ["-B", "-X", "utf8", fileURLToPath(new URL("./regions.py", import.meta.url))];
  const body = JSON.stringify({ regions: selected, pointSize });
  const output = await new Promise((resolve, reject) => {
    const child = execFile(python, args, { signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (signal?.aborted) return reject(signal.reason);
      if (!error) return resolve(stdout);
      const reason = error.code === 3 ? stderr.trim().split("\n").at(-1) : error.code ?? error.signal;
      reject(new Error("批注转原图坐标失败，请核对 Python、Pillow 与原图：" + reason));
    });
    child.stdin.on("error", error => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin.end(body);
  });
  signal?.throwIfAborted();
  let result;
  try {
    result = JSON.parse(output);
  } catch {
    throw new Error("批注坐标转换未返回合法 JSON");
  }
  check(Array.isArray(result) && result.length === selected.length, "批注坐标转换返回的条数不符");
  const pixels = (value, count) => Array.isArray(value) && value.length === count
    && value.every(n => Number.isSafeInteger(n) && n >= 0);
  for (const [i, { id, file, annotation }] of selected.entries()) {
    const image = result[i];
    check(image?.id === id && image.file === file, "批注坐标转换返回的原图不符：" + id);
    if (annotation.type === "point") {
      check(pixels(image.point, 2), "批注坐标转换返回的点无效：" + id);
    }
    if (annotation.type === "rect" || pointSize !== undefined) {
      const { crop } = image;
      check(pixels(crop, 4) && crop[0] < crop[2] && crop[1] < crop[3], "批注坐标转换返回的裁框无效：" + id);
    }
  }
  return result;
}

async function render({ info, groups }, { callback, ctx, base, outDir: output, options }) {
  const images = originals(groups);
  if (!images.length) return { status: "skipped", reason: "没有可拼版的原件" };
  const outDir = output === undefined ? join(dirname(info.mapFile), "board-" + randomUUID())
    : resolve(base, text(output, "outDir", true));
  check(!existsSync(outDir), "拼板 outDir 已存在，请改用新目录：" + outDir);
  const input = { images, preset: "review", ...options, label: { content: "id", small: "outside" }, outDir };
  if (!callback) return { status: "ready", input };
  try {
    return await ctx.call(callback, input);
  } catch (error) {
    ctx?.signal?.throwIfAborted();
    throw new Error("拼板回调失败：" + error.message + "；保留映射，可用 board 重试：" + info.mapFile);
  }
}

export async function create(input, ctx) {
  const { data, base, callback, options } = await withBoard(input, ctx);
  ctx?.signal?.throwIfAborted();
  const { outDir, ...spec } = data;
  if ("groups" in spec) fields(spec, ["title", "groups"], "创建");
  const initial = { title: text(spec.title ?? "评选", "title"), note: "", completedVersion: null, groups: {} };
  addGroups(initial, "groups" in spec ? spec.groups : [spec], base, previousItems);
  if (spec.from && spec.title === undefined) initial.title = initial.groups.G01.title || initial.title;
  const batch = createMap(initial, base, outDir);
  const connection = await link(batch, ctx?.signal);
  ctx?.signal?.throwIfAborted();
  const result = inspect(batch, callback ? {} : undefined);
  const board = callback ? await render(result, { callback, ctx, base, options }) :
    { status: "skipped", reason: "未指定拼板回调，网页可独立评选" };
  return { ...result.info, ...connection, board };
}

export async function open(input, ctx) {
  const { mapFile, data } = existing(request(input));
  const batch = load(mapFile, data);
  return { ...inspect(batch).info, ...await link(batch, ctx?.signal) };
}

export async function append(input) {
  const { mapFile, data, base } = existing(request(input), ["group", "items", "groups", "updates"]);
  const batch = await update(mapFile, data, "agent", state => appendTo(state, data, base));
  return inspect(batch).info;
}

export async function complete(input) {
  const { mapFile, data } = existing(request(input));
  check(Number.isSafeInteger(data.version), "请先 read 核对已保存的 version，再确认完成");
  const batch = await update(mapFile, data, "user", (state, version) => feedback(state, version, [{ complete: true }]));
  return inspect(batch).info;
}

export function read(input, ctx) {
  const { mapFile, data } = existing(request(input), ["view", "pointSize", ...filters]);
  const batch = load(mapFile, data);
  const filtered = filters.some(key => key in data);
  const view = choice(data.view ?? (filtered ? "merged" : "diff"), ["diff", "merged", "images", "regions"], "view");
  check(!filtered || view !== "diff", "完整差异不可筛选，请改用 merged");
  if ("pointSize" in data) {
    check(view === "regions" && Number.isSafeInteger(data.pointSize) && data.pointSize > 0,
      "pointSize 仅用于 view: regions，需为正整数像素");
  }
  const { info, groups, regions } = inspect(batch, data);
  if (view === "images") return { images: originals(groups), warnings: info.warnings };
  if (view === "regions") {
    return projectRegions(regions, data.pointSize, ctx?.signal).then(images => ({ images, warnings: info.warnings }));
  }
  const { title, note } = batch.state;
  if (view === "merged") return { ...info, title, note, groups };
  return {
    ...info, title, note, diff: batch.doc.diff,
    groups: groups.map(({ id, answer, noneOf, rank, items }) => ({
      id, answer, noneOf, rank, items: items.map(({ id, mark }) => ({ id, mark })),
    })),
  };
}

export async function board(input, ctx) {
  const { mapFile, data, base, callback, options } = existing(await withBoard(input, ctx), ["outDir", ...filters]);
  ctx?.signal?.throwIfAborted();
  const result = inspect(load(mapFile, data), data);
  const board = await render(result, { callback, ctx, base, outDir: data.outDir, options });
  return { ...result.info, board };
}
