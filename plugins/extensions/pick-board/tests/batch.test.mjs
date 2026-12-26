import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { append, board, complete, create, open, read } from "../actions.mjs";
import { serve } from "../server.mjs";
import { displayQuery, imagesChanged } from "../web/viewer.js";

const root = mkdtempSync(join(tmpdir(), "pick-board-"));
const isolated = { HOME: root, USERPROFILE: root, JR_HOME: join(root, "jr"),
  PICK_BOARD_PORT: undefined, PICK_BOARD_PYTHON: undefined };
const previous = {};
let server;

async function listen() {
  server = await serve(0);
  process.env.PICK_BOARD_PORT = String(server.address().port);
}

async function close() {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

test.before(async () => {
  for (const [key, value] of Object.entries(isolated)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await listen();
});
test.after(async () => {
  try {
    if (server?.listening) await close();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

async function get(url, path = "state") {
  const res = await fetch(url + path);
  assert.equal(res.status, 200);
  return res.json();
}

async function save(url, version, changes, expected = 200, query = "") {
  const res = await fetch(url + "save" + query, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version, changes }),
  });
  const data = await res.json();
  assert.equal(res.status, expected, data.error);
  return data;
}

test("按方合段、否决范围、同段撤销和跨段清空，按已保存版本完成", async () => {
  const { mapFile, url, board } = await create({ baseDir: root, items: ["甲", "乙", "丙"], select: "mark" });
  assert.equal(board.status, "skipped");
  const group = "G01";
  const first = await save(url, 0, [{ group, none: true }]);
  assert.equal(first.groups[0].answer, "none");
  await save(url, 1, [{ group, item: "M02", note: "肩甲可用" }]);
  const extra = await append({ mapFile, version: 2, group, items: ["丁"] });
  assert.equal(extra.version, 3);
  await save(url, 2, [{ note: "旧页" }], 409);
  const pending = read({ mapFile });
  assert.equal(pending.note, "");
  assert.deepEqual(pending.groups[0].items.map(i => i.mark), ["rejected", "rejected", "rejected", "pending"]);
  const selection = await save(url, 3, [{ group, item: "M04", mark: "primary" }]);
  assert.deepEqual(selection.groups[0].items.map(item => item.mark), ["rejected", "rejected", "rejected", "primary"]);
  const diff = read({ mapFile }).diff;
  assert.deepEqual(diff.map(d => d.by), ["user", "agent", "user"]);
  assert.deepEqual(diff[0].groups.G01.noneOf, ["M01", "M02", "M03"]);
  assert.equal(diff[0].groups.G01.items.M02.note, "肩甲可用");
  assert.equal(diff[1].groups.G01.items.M04.body, "丁");
  await save(url, 4, [{ group, item: "M04", mark: "pending" }]);
  assert.equal(read({ mapFile }).diff.length, 2);
  const cleared = await save(url, 5, [{ group, item: "M02", note: "" }]);
  assert.equal(cleared.groups[0].answer, "unanswered");
  assert.equal(read({ mapFile }).diff[2].groups.G01.items.M02.note, "");
  await assert.rejects(complete({ mapFile, version: 5 }), /版本/);
  assert.equal((await complete({ mapFile, version: 6 })).status, "completed");
  const next = await save(url, 7, [{ note: "改了" }]);
  assert.deepEqual([next.status, next.completedVersion], ["modified", 7]);
  assert.equal((await save(url, 8, [{ complete: true }])).completedVersion, 9);
  assert.equal((await append({ mapFile, groups: [{ items: ["新题"] }] })).status, "modified");
});

test("各题独立，原文与改稿、文字选区、标签和自填可在重启后续评", async () => {
  const { mapFile, url } = await create({ baseDir: root, groups: [
    { items: ["改稿文本", "备选"], editable: true },
    { items: ["蓝", "红"], custom: true, select: "multiple" },
    { items: ["先", "后"], select: "rank" },
  ] });
  const item = { group: "G01", item: "M01" };
  const text = { id: "q", type: "text", start: 0, end: 2, quote: "改稿", before: "", after: "文本", note: "保留" };
  const invalid = await save(url, 0, [{ ...item, edit: "不保存" }, { group: "G02", item: "M03", edit: "禁止" }], 400);
  assert.match(invalid.error, /改写/);
  assert.equal(read({ mapFile, view: "merged" }).groups[0].items[0].edit, null);
  const saved = await save(url, 0, [
    { ...item, edit: "用户改稿", annotations: [text], tags: ["正文"], mark: "primary" },
    { group: "G01", item: "M02", mark: "primary" },
    { group: "G02", add: { body: "青" } }, { group: "G02", note: "可跳过" },
    { group: "G03", rank: ["M06", "M05"] }, { complete: true },
  ]);
  assert.deepEqual(saved.groups.map(g => g.answer), ["answered", "unanswered", "answered"]);
  assert.deepEqual(saved.groups[0].items.map(i => i.mark), ["pending", "primary"]);
  const custom = saved.groups[1].items[2];
  assert.deepEqual([custom.id, custom.body, custom.custom], ["M07", "青", true]);
  await append({ mapFile, updates: [{ ...item, body: "模型修订", ai: "可试" }] });
  await close();
  await listen();
  const reopened = await open({ mapFile });
  assert.notEqual(reopened.url, url);
  const restored = await get(reopened.url);
  assert.deepEqual(restored.groups[2].rank, ["M06", "M05"]);
  const matches = read({ mapFile, tag: "正文" }).groups.flatMap(g => g.items);
  assert.deepEqual(matches.map(i => i.id), ["M01"]);
  const [selected] = matches;
  assert.deepEqual([selected.body, selected.edit, selected.annotations], ["模型修订", "用户改稿", [text]]);
  assert.equal(JSON.parse(readFileSync(mapFile)).initial.groups.G01.items.M01.body, "改稿文本");
  assert.equal((await save(reopened.url, 2, [{ ...item, edit: null }])).groups[0].items[0].edit, null);
});

// 8×4 PNG，让归一化点框换算时的宽高颠倒可见。
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAD0lEQVR4nGNkwAFYqCcBAAMgAA5SLchgAAAAAElFTkSuQmCC", "base64");

test("盲题只发公开内容，拼板与批注保留原号，换图只提醒、缺图跳过", async () => {
  const files = ["secret-one.png", "secret-two.png", "secret-three.png"];
  for (const file of files) writeFileSync(join(root, file), png);
  const first = { title: "secret-title", ai: "secret-ai", source: "secret-source", group: "secret-pair" };
  const { url, mapFile, board: result } = await create({
    baseDir: root, mode: "blind", items: files.map((file, i) => i < 2 ? { ...first, file } : file),
    board: { $render: {} },
  }, { call: (_, input) => input });
  const pair = result.images.filter(image => image.group);
  assert.deepEqual(pair.map(image => image.file), files.slice(0, 2).map(file => join(root, file)));
  assert.equal(pair[0].group, pair[1].group);
  assert.deepEqual(result.label, { content: "id", small: "outside" });
  assert.deepEqual(result.images.map(image => image.id), ["M01", "M02", "M03"]);
  const blind = await get(url);
  assert.doesNotMatch(JSON.stringify(blind), /secret/);
  const withAI = JSON.stringify(await get(url, "state?ai=1"));
  assert.match(withAI, /secret-ai/);
  assert.doesNotMatch(withAI, /secret-(source|title|one)/);
  const withSource = await get(url, "state?source=1");
  assert.doesNotMatch(JSON.stringify(withSource), /secret-ai/);
  assert.match(JSON.stringify(withSource), /secret-source/);
  assert.deepEqual(withSource.groups[0].items.map(i => [i.id, i.images[0].file]),
    result.images.map(i => [i.id, i.file]));
  const entry = { group: "G01", item: pair[0].id };
  const point = { id: "p", type: "point", image: 0, x: 1, y: 1, note: "点" };
  const rect = { id: "r", type: "rect", image: 0, x: 0.5, y: 0.3, w: 0.5, h: 0.5, note: "位置", tags: ["框"] };
  await save(url, 0, [{ ...entry, annotations: [{ ...rect, w: 0.6 }] }], 400);
  await save(url, 0, [{ ...entry, annotations: [point, rect], mark: "primary" }]);
  assert.deepEqual(read({ mapFile, view: "images", mark: "primary" }), { images: [pair[0]], warnings: [] });
  assert.deepEqual(read({ mapFile, tag: "框" }).groups[0].items[0].annotations, [point, rect]);
  const regions = await read({ mapFile, view: "regions" });
  assert.deepEqual(regions, { images: [
    { id: entry.item + "-A1", file: pair[0].file, point: [7, 3] },
    { id: entry.item + "-A2", file: pair[0].file, crop: [4, 1, 8, 4] },
  ], warnings: [] });
  writeFileSync(pair[0].file, Buffer.concat([png, Buffer.alloc(1)]));
  const firstChange = await save(url, 1, [{ ...entry, note: "核对换图" }]);
  assert.ok(imagesChanged(blind.groups[0], firstChange.groups[0]));
  const savedImage = firstChange.groups[0].items.find(i => i.id === entry.item).images[0];
  assert.equal(savedImage.status, "changed");
  assert.doesNotMatch(savedImage.url, /secret/);
  writeFileSync(pair[0].file, Buffer.concat([png, Buffer.alloc(2)]));
  // 只替换同一张图，状态仍为 changed；不能让另一张缺图替它触发刷新。
  const renewed = await get(url);
  assert.ok(imagesChanged(firstChange.groups[0], renewed.groups[0]));
  assert.ok(!imagesChanged(renewed.groups[0], (await get(url)).groups[0]));
  const changed = renewed.groups[0].items.find(i => i.id === entry.item);
  assert.equal(changed.images[0].status, "changed");
  assert.notEqual(changed.images[0].url, savedImage.url);
  const response = await fetch(new URL(changed.images[0].url, url));
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.concat([png, Buffer.alloc(2)]));
  renameSync(pair[1].file, pair[1].file + ".moved");
  const reopened = await open({ mapFile });
  assert.deepEqual(reopened.warnings.map(w => [w.id, w.status]), [[entry.item, "changed"], [pair[1].id, "missing"]]);
  assert.deepEqual((await board({ mapFile })).board.input.images, result.images.filter(i => i.id !== pair[1].id));
  assert.equal(read({ mapFile }).version, 2);
});

test("按命中原图报告告警；点注贴边平移、超长截短，私有批注按原序号回查", async () => {
  const files = ["left.png", "right.png", "unused.png"].map(name => join(root, name));
  for (const file of files) writeFileSync(file, png);
  const { mapFile, url } = await create({ baseDir: root, items: [{ images: files }, "其他"] });
  const point = { type: "point", image: 1, x: 1, y: 1, note: "私有点注", tags: ["取样"] };
  const annotations = [
    { ...point, id: "gone", image: 0 },
    { ...point, id: "edge" },
    { ...point, id: "other", image: 2, tags: [] },
    { ...point, id: "center", x: 0.5, y: 0.5 },
    { id: "box", type: "rect", image: 1, x: 0.25, y: 0, w: 0.5, h: 0.5, note: "原框", tags: ["取样"] },
  ];
  await save(url, 0, [{ group: "G01", item: "M01", annotations }]);
  renameSync(files[0], files[0] + ".moved");
  for (const file of files.slice(1)) writeFileSync(file, Buffer.concat([png, Buffer.alloc(1)]));
  const missing = { id: "M01", image: 0, status: "missing" };
  const changed = { id: "M01", image: 1, status: "changed" };
  const all = [missing, changed, { ...changed, image: 2 }];
  assert.deepEqual(read({ mapFile, ids: ["M02"] }).warnings, all);
  assert.deepEqual(read({ mapFile, view: "images", ids: ["M02"] }), { images: [], warnings: [] });
  const originals = read({ mapFile, view: "images" });
  assert.deepEqual(originals.warnings, all);
  assert.deepEqual(originals.images.map(i => i.id), ["M01-2", "M01-3"]);
  const query = { mapFile, view: "regions", tag: "取样" };
  assert.deepEqual(await read({ ...query, pointSize: 3 }), {
    images: [
      { file: files[1], id: "M01-2-A2", point: [7, 3], crop: [5, 1, 8, 4] },
      { file: files[1], id: "M01-2-A4", point: [4, 2], crop: [3, 1, 6, 4] },
      { file: files[1], id: "M01-2-A5", crop: [2, 0, 6, 2] },
    ], warnings: [missing, changed],
  });
  assert.deepEqual((await read({ ...query, pointSize: 6 })).images[1].crop, [1, 0, 7, 4]);
  renameSync(files[1], files[1] + ".moved");
  assert.deepEqual(await read({ ...query, pointSize: 192 }), {
    images: [], warnings: [missing, { ...missing, image: 1 }],
  });
  assert.deepEqual(read({ mapFile, ids: ["M01"] }).groups[0].items[0].annotations, annotations);
  for (const pointSize of [0, 1.5]) assert.throws(() => read({ ...query, pointSize }), /pointSize/);
  assert.throws(() => read({ mapFile, view: "images", pointSize: 3 }), /pointSize/);
});

test("从指定题取备选混入新图，独立编号，私有评论不进入网页或拼板", async () => {
  const oldFile = join(root, "old.png");
  const newFile = join(root, "new.png");
  writeFileSync(oldFile, png);
  writeFileSync(newFile, png);
  const old = await create({ baseDir: root, groups: [
    { items: ["别题"], select: "mark" },
    { title: "材质", description: "选细节", layout: "grid", tags: ["质感"], select: "mark",
      items: ["不带走", { title: "旧标题", source: "旧来源", ai: "旧初评", editable: true,
        images: [{ file: oldFile, min_scale: 0.5 }] }] },
  ] });
  const annotation = { id: "p", type: "point", image: 0, x: 0, y: 0, note: "旧批注" };
  await save(old.url, 0, [
    { group: "G01", item: "M01", mark: "shortlist" },
    { group: "G02", item: "M03", mark: "shortlist", edit: "展示稿",
      note: "旧短评", tags: ["旧标签"], annotations: [annotation] },
    { complete: true },
  ]);
  const before = readFileSync(old.mapFile);
  const from = { mapFile: old.mapFile, batchId: old.batchId, version: 1, group: "G02" };
  const options = { preset: ["review", "codex"], min_image_edge: 2, min_scale: 0.25 };
  const request = join(root, "again.json");
  writeFileSync(request, JSON.stringify({ from: { ...from, mark: "shortlist", keepNotes: true }, items: ["new.png"] }));
  writeFileSync(oldFile, Buffer.concat([png, Buffer.alloc(1)]));
  const next = await create({ request, options, board: { $render: {} } }, { call: (_, input) => input });
  const { mapFile, url, board: input } = next;
  assert.notEqual(next.batchId, old.batchId);
  assert.deepEqual([next.version, next.status], [0, "draft"]);
  const merged = read({ mapFile, view: "merged" });
  const [group] = merged.groups;
  assert.deepEqual([merged.title, group.description, group.layout, group.tags], ["材质", "选细节", "grid", ["质感"]]);
  assert.deepEqual([group.id, group.mode, group.order, group.answer], ["G01", "blind", "shuffle", "unanswered"]);
  assert.deepEqual(group.items.map(i => [i.id, i.mark]), [["M01", "pending"], ["M02", "pending"]]);
  const carried = group.items.find(i => i.previous);
  assert.deepEqual([group.editable, carried.editable], [false, true]);
  assert.deepEqual([carried.body, carried.note, carried.tags, carried.annotations], ["展示稿", "", [], []]);
  const origin = { batchId: old.batchId, version: 1, group: "G02", id: "M03" };
  assert.deepEqual(carried.previous, { ...origin,
    note: "旧短评", ai: "旧初评", tags: ["旧标签"], annotations: [annotation] });
  assert.deepEqual(next.warnings, [{ id: carried.id, image: 0, status: "changed" }]);
  assert.doesNotMatch(JSON.stringify(await get(url)), /旧|previous|M03|old\.png/);
  const revealed = await save(url, 0, [{ note: "新评" }], 200, "?source=1&ai=1");
  assert.doesNotMatch(JSON.stringify(revealed), /旧短评|旧标签|旧批注|旧初评|previous|M03/);
  assert.match(JSON.stringify(revealed), /旧来源/);
  assert.deepEqual(input.images.map(i => i.id), ["M01", "M02"]);
  assert.deepEqual(input.images.find(i => i.file === oldFile), { file: oldFile, id: carried.id, min_scale: 0.5 });
  assert.ok(input.images.some(i => i.file === newFile));
  assert.doesNotMatch(JSON.stringify(input), /旧|previous|M03/);
  assert.deepEqual(input.label, { content: "id", small: "outside" });
  for (const [key, value] of Object.entries(options)) assert.deepEqual(input[key], value);
  const retry = await board({ mapFile, options });
  assert.notEqual(retry.board.input.outDir, input.outDir);
  assert.deepEqual(retry.board.input, { ...input, outDir: retry.board.input.outDir });
  const fresh = await create({ baseDir: root, from });
  const [freshGroup] = read({ mapFile: fresh.mapFile, view: "merged" }).groups;
  assert.deepEqual(freshGroup.items.map(item => item.previous), [origin]);
  assert.doesNotMatch(JSON.stringify(freshGroup), /旧短评|旧标签|旧批注|旧初评/);
  await assert.rejects(create({ baseDir: root, from, order: "given" }), /shuffle/);
  await assert.rejects(create({ baseDir: root, from: { ...from, version: 0 } }), /版本/);
  await assert.rejects(create({ baseDir: root, from: { ...from, mark: "primary" }, items: ["新项"] }), /未选中/);
  await assert.rejects(create({ baseDir: root, from, options: { label: { content: "name" } } }), /label/);
  assert.deepEqual(readFileSync(old.mapFile), before);
});

test("复评改稿权限拒绝空值，关闭后网页不得改写继承项", async () => {
  const old = await create({ baseDir: root, editable: true, items: ["甲"] });
  const round = { baseDir: root, items: ["乙"], from: { mapFile: old.mapFile, ids: ["M01"] } };
  const { mapFile, url } = await create({ ...round, editable: false });
  const [group] = (await get(url)).groups;
  const carried = group.items.find(item => item.body === "甲");
  const denied = await save(url, 0, [{ group: group.id, item: carried.id, edit: "越权改稿" }], 400);
  assert.match(denied.error, /改写/);
  assert.equal(group.editable, false);
  assert.deepEqual(group.items.map(item => item.editable), [false, false]);
  const saved = read({ mapFile, ids: [carried.id] });
  assert.deepEqual([saved.version, saved.groups[0].items[0].edit], [0, null]);
  await assert.rejects(create({ ...round, editable: null }), /editable/);
});

test("纯明选首次追加盲题，默认轮询和保存都不得下发来源与初评", async () => {
  const { url, mapFile } = await create({ baseDir: root, items: [{ title: "明选可只用标题" }] });
  const open = await get(url);
  assert.ok(open.source && open.ai);
  const file = join(root, "private.png");
  writeFileSync(file, "fixture");
  await append({ mapFile, groups: [{ mode: "blind", items: [
    { file, title: "private-title", source: "private-source", ai: "private-ai" },
  ] }] });
  const query = displayQuery(open);
  const poll = await get(url, "state" + query);
  for (const response of [poll, await save(url, 1, [{ note: "保留" }], 200, query)]) {
    assert.equal(response.source, false);
    assert.equal(response.ai, false);
    assert.doesNotMatch(JSON.stringify(response), /private/);
  }
  const revealed = await get(url, "state" + displayQuery(poll, { source: true, ai: false }));
  assert.match(JSON.stringify(revealed), /private-title/);
  assert.doesNotMatch(JSON.stringify(revealed), /private-ai/);
});

test("盲选原文和改稿都必须能在隐藏标题时展示", async () => {
  const hidden = { title: "来源" };
  const spec = { baseDir: root, mode: "blind", editable: true, custom: true };
  await assert.rejects(create({ ...spec, items: [hidden] }), /正文/);
  const { url, mapFile } = await create({ ...spec, items: [{ ...hidden, body: "公开" }] });
  const group = "G01", item = "M01";
  await assert.rejects(append({ mapFile, group, items: [hidden] }), /正文/);
  await assert.rejects(append({ mapFile, updates: [{ group, item, body: "" }] }), /正文/);
  assert.match((await save(url, 0, [{ group, add: hidden }], 400)).error, /正文/);
  assert.match((await save(url, 0, [{ group, item, edit: "  " }], 400)).error, /正文/);
  const edited = await save(url, 0, [{ group, item, edit: "替代" }]);
  assert.equal(edited.groups[0].items[0].edit, "替代");
  await assert.rejects(append({ mapFile, updates: [{ group, item, body: "" }] }), /正文/);
  const restored = await save(url, 1, [{ group, item, edit: null }]);
  const original = restored.groups[0].items[0];
  assert.deepEqual([original.body, original.edit], ["公开", null]);
});

test("拼版失败可从原映射重开；重试新建不得覆盖已保存意见", async () => {
  const outDir = join(root, "render-failed");
  const mapFile = join(outDir, "pick-board.json");
  // 回调拒绝前不解码原件，只用目录里的合成文件验证映射落盘与恢复。
  const file = join(root, "test.png");
  writeFileSync(file, "fixture");
  const input = { items: [file], mode: "blind", outDir };
  await assert.rejects(create({ ...input, board: { $render: {} } }, {
    call() { throw new Error("无法同页"); },
  }), /无法同页.*保留映射/);
  const { url } = await open({ mapFile });
  await save(url, 0, [{ note: "继续评选" }]);
  await assert.rejects(create(input), /已存在/);
  assert.equal(read({ mapFile }).note, "继续评选");
});

test("不同链接同号隔离，跨源和原路径被替换后的旧页面不得写入", async () => {
  const a = await create({ baseDir: root, items: ["A"] });
  const b = await create({ baseDir: root, items: ["B"] });
  await save(a.url, 0, [{ group: "G01", item: "M01", note: "只给 A" }]);
  assert.equal((await get(a.url)).groups[0].items[0].note, "只给 A");
  assert.equal((await get(b.url)).groups[0].items[0].note, "");
  assert.equal((await fetch(b.url + "state", { headers: { Origin: "https://example.invalid" } })).status, 403);
  renameSync(a.mapFile, a.mapFile + ".prior");
  renameSync(b.mapFile, a.mapFile);
  await save(a.url, 0, [{ note: "不可写" }], 409);
  assert.equal(read({ mapFile: a.mapFile }).note, "");
});
