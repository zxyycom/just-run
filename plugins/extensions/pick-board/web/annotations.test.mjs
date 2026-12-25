import assert from "node:assert/strict";
import test from "node:test";
import { locateQuote, pointAt, rectangle } from "./annotations.js";

test("改稿后按上下文找回同文中的原句，偏移按 UTF-16 计", () => {
  const anchor = { start: 2, end: 6, quote: "保留轮廓", before: "侧面", after: "。" };
  assert.equal(locateQuote("正面保留轮廓。\n🔎侧面保留轮廓。", anchor), 12);
  assert.equal(locateQuote("🔎侧面保留轮廓。", anchor), 4);
  assert.equal(locateQuote("侧面保留轮廓？", anchor), null);
  assert.equal(locateQuote("侧面改成剪影。", anchor), null);
  assert.equal(locateQuote("侧面保留轮廓。侧面保留轮廓。", anchor), null);
});

test("删掉被批注的正面句，不把批注转挂到唯一剩下的侧面句", () => {
  const first = { start: 2, end: 6, quote: "保留轮廓", before: "正面", after: "。侧面保留轮廓。" };
  assert.equal(locateQuote("正面保留轮廓。侧面保留轮廓。", first), 2);
  assert.equal(locateQuote("侧面保留轮廓。", first), null);
});

test("放大平移后的反向框选以实际图像为准，拖出画面时截在原图边缘", () => {
  const image = { left: -120, top: 40, width: 800, height: 400 };
  const a = pointAt(image, 480, 240);
  const b = pointAt(image, 80, 12);
  assert.deepEqual(a, { x: .75, y: .5 });
  assert.deepEqual(rectangle(a, b), { x: .25, y: 0, w: .5, h: .5 });
});
