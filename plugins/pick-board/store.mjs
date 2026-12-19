import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { check, code, marks, merged, revise, text } from "./model.mjs";
import { mime } from "./sources.mjs";

const format = "pick-board/1";

export function createMap(initial, base, outDir) {
  const dir = outDir === undefined ? join(base, "pick-" + randomUUID()) : resolve(base, text(outDir, "outDir", true));
  mkdirSync(dirname(dir), { recursive: true });
  try {
    mkdirSync(dir);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("outDir 已存在，请改用新目录：" + dir);
    throw error;
  }
  const mapFile = join(dir, "pick-board.json");
  const doc = { format, batchId: randomUUID(), version: 0, initial, diff: [] };
  writeFileSync(mapFile, JSON.stringify(doc), { flag: "wx", mode: 0o600, flush: true });
  return { mapFile, doc, state: initial };
}

function validate(state, version) {
  const valid = ok => check(ok, "题目、候选或版本数据损坏");
  const groupIds = Object.keys(state.groups);
  valid(groupIds.length && typeof state.title === "string" && typeof state.note === "string");
  valid(state.completedVersion === null ||
    (Number.isSafeInteger(state.completedVersion) && state.completedVersion >= 1 && state.completedVersion <= version));
  const ids = new Set();
  for (const [index, id] of groupIds.entries()) {
    const group = state.groups[id];
    valid(id === code("G", index + 1) && ["blind", "open"].includes(group.mode) && Object.keys(group.items).length);
    valid(["one", "multiple", "mark", "rank"].includes(group.select) && ["given", "shuffle"].includes(group.order));
    valid(Array.isArray(group.noneOf) && Array.isArray(group.rank) && Array.isArray(group.tags));
    for (const key of [...group.noneOf, ...group.rank]) valid(Object.hasOwn(group.items, key));
    for (const [id, item] of Object.entries(group.items)) {
      valid(!ids.has(id) && marks.includes(item.mark) && Array.isArray(item.tags) &&
        Array.isArray(item.annotations) && Array.isArray(item.images) && typeof item.body === "string");
      ids.add(id);
      for (const { file, stamp } of item.images) valid(isAbsolute(file) && mime(file) && typeof stamp === "string");
    }
  }
  for (let n = 1; n <= ids.size; n++) valid(ids.has(code("M", n)));
}

export function load(mapFile, { batchId, version } = {}, writingAs) {
  let doc, snapshot;
  try {
    doc = JSON.parse(readFileSync(mapFile, "utf8"));
    check(doc.format === format && typeof doc.batchId === "string" && doc.batchId.length === 36 &&
      Number.isSafeInteger(doc.version) && doc.version >= 0 && Array.isArray(doc.diff), "格式不是 " + format);
    snapshot = merged(doc, writingAs);
    validate(snapshot.state, doc.version);
  } catch (error) {
    const reason = error instanceof SyntaxError ? "JSON 格式错误" : error.message;
    throw new Error("无法读取评选映射 " + mapFile + "：" + reason, { cause: error });
  }
  check(batchId === undefined || doc.batchId === batchId, "此位置已换成另一批评选，请核对映射并重新打开", 409);
  check(version === undefined || doc.version === version, "保存版本已变化，请刷新核对后再提交", 409);
  return { mapFile, doc, ...snapshot };
}

// 所有写入口共用文件锁；锁内重读和校验，不以旧快照覆盖其他进程的改动。
export async function update(mapFile, expected, by, change) {
  const lock = mapFile + ".lock";
  for (let i = 0; ; i++) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      check(i < 50, "映射写锁忙，请稍后重试；若一直被锁，请检查是否有中断的写入", 409);
      await delay(20);
    }
  }
  try {
    const batch = load(mapFile, expected, by);
    const { doc, state } = batch;
    const previous = doc.version;
    revise(batch, by, change);
    if (doc.version !== previous) {
      validate(state, doc.version);
      const temp = mapFile + "." + randomUUID() + ".tmp";
      writeFileSync(temp, JSON.stringify(doc), { flag: "wx", mode: 0o600, flush: true });
      try {
        renameSync(temp, mapFile);
      } catch (error) {
        unlinkSync(temp);
        throw error;
      }
    }
    return { mapFile, doc, state };
  } finally {
    rmdirSync(lock);
  }
}
