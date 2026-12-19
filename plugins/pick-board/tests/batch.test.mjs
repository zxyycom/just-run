import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { append, board, complete, create, open, read } from "../actions.mjs";
import { serve } from "../server.mjs";

const root = mkdtempSync(join(tmpdir(), "pick-board-"));
const previous = process.env.PICK_BOARD_PORT;
let server;

async function listen() {
  server = await serve(0);
  process.env.PICK_BOARD_PORT = String(server.address().port);
}

async function close() {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

test.before(listen);
test.after(async () => {
  if (server?.listening) await close();
  if (previous === undefined) delete process.env.PICK_BOARD_PORT;
  else process.env.PICK_BOARD_PORT = previous;
  rmSync(root, { recursive: true, force: true });
});

async function get(url, path = "state") {
  const res = await fetch(url + path);
  assert.equal(res.status, 200);
  return res.json();
}

async function save(url, version, changes, expected = 200) {
  const res = await fetch(url + "save", {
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
  await save(url, 0, [{ ...item, edit: "不保存" }, { group: "G02", item: "M03", edit: "禁止" }], 400);
  const saved = await save(url, 0, [
    { ...item, edit: "用户改稿", annotations: [text], tags: ["正文"], mark: "primary" },
    { group: "G01", item: "M02", mark: "primary" },
    { group: "G02", add: { body: "青" } }, { group: "G02", note: "可跳过" },
    { group: "G03", rank: ["M06", "M05"] }, { complete: true },
  ]);
  assert.deepEqual(saved.groups.map(g => g.answer), ["answered", "unanswered", "answered"]);
  assert.deepEqual(saved.groups[0].items.map(i => i.mark), ["pending", "primary"]);
  assert.equal(saved.groups[1].items[2].custom, true);
  await append({ mapFile, updates: [{ ...item, body: "模型修订", ai: "可试" }] });
  await close();
  await listen();
  const reopened = await open({ mapFile });
  assert.notEqual(reopened.url, url);
  const restored = await get(reopened.url);
  assert.deepEqual(restored.groups[2].rank, ["M06", "M05"]);
  const selected = read({ mapFile, tag: "正文" }).groups[0].items[0];
  assert.deepEqual([selected.body, selected.edit, selected.annotations], ["模型修订", "用户改稿", [text]]);
  assert.equal(JSON.parse(readFileSync(mapFile)).initial.groups.G01.items.M01.body, "改稿文本");
  assert.equal((await save(reopened.url, 2, [{ ...item, edit: null }])).groups[0].items[0].edit, null);
});

test("盲题只发公开内容，拼板与批注保留原号，换图只提醒、缺图跳过", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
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
  assert.equal(result.label.small, "outside");
  assert.deepEqual(result.images.map(image => image.id), ["M01", "M02", "M03"]);
  const blind = await get(url);
  assert.doesNotMatch(JSON.stringify(blind), /secret/);
  assert.match(JSON.stringify(await get(url, "state?ai=1")), /secret-ai/);
  assert.doesNotMatch(JSON.stringify(await get(url, "state?ai=1")), /secret-source/);
  assert.doesNotMatch(JSON.stringify(await get(url, "state?source=1")), /secret-ai/);
  assert.match(JSON.stringify(await get(url, "state?source=1")), /secret-source/);
  const entry = { group: "G01", item: pair[0].id };
  const point = { id: "p", type: "point", image: 0, x: 0.5, y: 0.5, note: "点" };
  const rect = { ...point, id: "r", type: "rect", w: 0.5, h: 0.5, tags: ["框"] };
  await save(url, 0, [{ ...entry, annotations: [{ ...rect, w: 0.6 }] }], 400);
  await save(url, 0, [{ ...entry, annotations: [point, rect], mark: "primary" }]);
  assert.equal(read({ mapFile, view: "images", mark: "primary" })[0].file, pair[0].file);
  assert.deepEqual(read({ mapFile, tag: "框" }).groups[0].items[0].annotations, [point, rect]);
  writeFileSync(pair[0].file, Buffer.concat([png, Buffer.alloc(1)]));
  renameSync(pair[1].file, pair[1].file + ".moved");
  const reopened = await open({ mapFile });
  assert.deepEqual(reopened.warnings.map(w => [w.id, w.status]), [[entry.item, "changed"], [pair[1].id, "missing"]]);
  const renewed = await get(reopened.url);
  const changed = renewed.groups[0].items.find(i => i.id === entry.item);
  assert.equal(changed.images[0].status, "changed");
  assert.equal((await (await fetch(new URL(changed.images[0].url, url))).arrayBuffer()).byteLength, png.length + 1);
  assert.deepEqual((await board({ mapFile })).board.input.images, result.images.filter(i => i.id !== pair[1].id));
  assert.equal(read({ mapFile }).version, 1);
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
  assert.equal((await get(b.url)).groups[0].items[0].note, "");
  assert.equal((await fetch(b.url + "state", { headers: { Origin: "https://example.invalid" } })).status, 403);
  renameSync(a.mapFile, a.mapFile + ".prior");
  renameSync(b.mapFile, a.mapFile);
  await save(a.url, 0, [{ note: "不可写" }], 409);
  assert.equal(read({ mapFile: a.mapFile }).note, "");
});
