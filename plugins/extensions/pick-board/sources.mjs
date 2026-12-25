import { randomInt } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import { candidate, check, checkContent, choice, code, fields, find, nextNumber, strings, text } from "./model.mjs";

const types = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".avif": "image/avif", ".bmp": "image/bmp",
};
export const mime = file => types[extname(file).toLowerCase()];

function stamp(file) {
  try {
    const stat = statSync(file, { bigint: true });
    return stat.isFile() ? [stat.size, stat.mtimeNs, stat.ctimeNs].join(":") : null;
  } catch {
    return null;
  }
}

export function imageInfo(image) {
  const now = stamp(image.file);
  return { stamp: now, status: !now ? "missing" : now === image.stamp ? "ok" : "changed" };
}

export function checkMinimums(options) {
  if ("min_image_edge" in options) check(Number.isSafeInteger(options.min_image_edge) && options.min_image_edge >= 0,
    "min_image_edge 需要非负整数像素");
  if ("min_scale" in options) check(Number.isFinite(options.min_scale) && options.min_scale >= 0,
    "min_scale 需要非负数");
}

function image(entry, base) {
  if (typeof entry === "string") entry = { file: entry };
  fields(entry, ["file", "min_scale", "min_image_edge"], "图片");
  checkMinimums(entry);
  const file = resolve(base, text(entry.file, "file", true));
  check(mime(file), "不支持的图片扩展名：" + extname(file));
  const original = stamp(file);
  check(original, "找不到原图：" + file);
  return { ...entry, file, stamp: original };
}

function expand(items, base) {
  if (typeof items === "string") {
    const dir = resolve(base, text(items, "图片目录", true));
    items = readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isFile() && mime(entry.name))
      .map(entry => resolve(dir, entry.name))
      .sort(new Intl.Collator("zh-CN", { numeric: true }).compare);
  }
  check(Array.isArray(items) && items.length, "items 需要非空候选列表或含图片的目录");
  return items.map(item => {
    if (typeof item === "string") return mime(item) ? { file: item } : { body: item };
    fields(item, ["file", "images", "title", "body", "ai", "source", "group", "editable"], "候选");
    return item;
  });
}

function addItems(group, entries, base, first, carried = []) {
  const blocks = [];
  const used = new Set();
  function collect(pair, item) {
    if (!pair || pair !== blocks.at(-1)?.pair) {
      check(!used.has(pair), "同一对照组请连续填写");
      if (pair) used.add(pair);
      blocks.push({ pair, items: [] });
    }
    blocks.at(-1).items.push(item);
  }
  // 旧对照组和新增组即使同名也不能拼成一组；统一洗牌后再发公开编号。
  for (const item of carried) collect(item.group && "old:" + item.group, item);
  const additions = carried.length && entries === undefined ? [] : expand(entries, base);
  for (const entry of additions) {
    const pair = entry.group === undefined ? "" : "new:" + text(entry.group, "对照组 group", true);
    check(!("file" in entry && "images" in entry), "候选 file 和 images 二选一");
    const images = "file" in entry ? [entry.file] : entry.images ?? [];
    check(Array.isArray(images), "images 需要图片列表");
    collect(pair, candidate(group.mode, {
      ...entry, editable: entry.editable ?? group.editable, images: images.map(file => image(file, base)),
    }));
  }
  if (group.order === "shuffle") {
    for (let i = blocks.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
    }
  }
  for (const block of blocks) {
    // 对照组代号也只用公开编号，避免在拼板参数里揭示来源。
    const publicGroup = block.pair ? code("M", first) : "";
    for (const item of block.items) {
      item.group = publicGroup;
      group.items[code("M", first++)] = item;
    }
  }
  return first;
}

const groupKeys = ["title", "description", "ai", "items", "custom", "editable", "tags", "mode", "order", "layout", "select"];

export function addGroups(state, specs, base, resolveFrom) {
  check(Array.isArray(specs) && specs.length, "groups 需要非空题目列表");
  let first = nextNumber(state);
  let index = Object.keys(state.groups).length;
  for (let spec of specs) {
    fields(spec, resolveFrom ? [...groupKeys, "from"] : groupKeys, "题目");
    const overrideEditable = "editable" in spec;
    let carried = [];
    if ("from" in spec) {
      const previous = resolveFrom(spec.from, base);
      const { title, description, layout, select, tags, custom, editable } = previous.group;
      check((spec.mode ?? "blind") === "blind" && (spec.order ?? "shuffle") === "shuffle",
        "从旧批次新建时须使用 blind 盲选和 shuffle 洗牌");
      carried = previous.items;
      spec = { title, description, layout, select, tags, custom, editable, ...spec, mode: "blind", order: "shuffle" };
    }
    const mode = choice(spec.mode ?? "open", ["blind", "open"], "mode");
    const blind = mode === "blind";
    const { custom = false, editable = false } = spec;
    check(typeof custom === "boolean" && typeof editable === "boolean", "custom、editable 需要布尔值");
    const group = {
      title: text(spec.title ?? "", "title"), description: text(spec.description ?? "", "description"),
      ai: text(spec.ai ?? "", "ai"), tags: strings(spec.tags ?? [], "tags"), mode,
      order: choice(spec.order ?? (blind ? "shuffle" : "given"), ["shuffle", "given"], "order"),
      layout: choice(spec.layout ?? (blind ? "focus" : "side"), ["grid", "side", "focus", "list"], "layout"),
      select: choice(spec.select ?? (blind ? "mark" : "one"), ["one", "multiple", "mark", "rank"], "select"),
      custom, editable,
      items: {}, note: "", rank: [], noneOf: [],
    };
    // 省略时保留各旧项的改稿权限；显式覆盖只使用已校验的题目值。
    if (overrideEditable) {
      for (const item of carried) item.editable = group.editable;
    }
    first = addItems(group, spec.items, base, first, carried);
    state.groups[code("G", ++index)] = group;
  }
}

export function appendTo(state, input, base) {
  check(input.groups || input.items || input.updates?.length, "请给出 groups、items 或 updates");
  if ("items" in input || "group" in input) {
    addItems(find(state.groups, input.group, "追加题目"), input.items, base, nextNumber(state));
  }
  if ("groups" in input) addGroups(state, input.groups, base);
  if ("updates" in input) {
    check(Array.isArray(input.updates), "updates 需要数组");
    for (const change of input.updates) {
      const perItem = change && Object.hasOwn(change, "item");
      const keys = ["title", "ai", perItem ? "body" : "description"];
      fields(change, ["group", ...(perItem ? ["item"] : []), ...keys], "说明更新");
      const group = find(state.groups, change.group, "题目");
      const entry = perItem ? find(group.items, change.item, "候选") : group;
      check(!entry.custom || !perItem, "不可代改用户自填项");
      for (const key of keys) if (key in change) entry[key] = text(change[key], key);
      if (perItem) checkContent(group.mode, entry);
    }
  }
}
