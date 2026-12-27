import assert from "node:assert/strict";
import { test } from "node:test";
import { capabilityMatcher, match } from "../../plugins/capabilities/index.ts";

const large = { resolution: "4k", images: { max: 6 } };
const small = { resolution: "2k", images: { max: 14 } };

test("12 张与 4K 必须在同一组命中；换序或逐次追加仍保留各组依据", () => {
  const images = { images: 12 }, resolution = { resolution: "4k" };
  const result = match({ groups: { large, small }, match: { ...images, ...resolution } });
  assert.equal(result.status, "miss");
  assert.deepEqual(result.groups, [
    { name: "large", status: "miss", conditions: [
      { field: "images", requested: 12, declared: { max: 6 }, status: "miss" },
      { field: "resolution", requested: "4k", declared: "4k", status: "match" },
    ] },
    { name: "small", status: "miss", conditions: [
      { field: "images", requested: 12, declared: { max: 14 }, status: "match" },
      { field: "resolution", requested: "4k", declared: "2k", status: "miss" },
    ] },
  ]);
  assert.deepEqual(match({ groups: { large, small }, match: [resolution, images] }), result);
  assert.deepEqual(match({ groups: { small, large }, match: [images, resolution] }), result);
});

test("组内冲突优先于未知，组间命中优先；缺字段不同于声明 null", () => {
  const select = capabilityMatcher({ images: 6, mode: null });
  const partial = { large, limited: { images: { max: 4 } } };
  const result = select(partial);
  assert.equal(result.status, "unknown");
  const mode = result.groups.find(group => group.name === "large")?.conditions.find(item => item.field === "mode");
  assert.deepEqual(mode, { field: "mode", requested: null, status: "unknown" });
  const matched = select({ ...partial, largeWithMode: { ...large, mode: null } });
  assert.equal(matched.status, "match");
  assert.deepEqual(matched.groups.filter(group => group.status !== "match"), result.groups);
  assert.deepEqual(Object.fromEntries(matched.groups.map(group => [group.name, group.status])), {
    large: "unknown", largeWithMode: "match", limited: "miss",
  });
});

test("同名条件不能互相覆盖；标量与上限都不做隐式类型转换", () => {
  const check = (conditions: unknown) => match({ groups: { large: { ...large, fast: false } }, match: conditions });
  const repeated = check([{ images: 7 }, { images: 6 }]);
  assert.equal(repeated.status, "miss");
  assert.deepEqual(repeated.groups[0].conditions.map(item => [item.requested, item.status]), [[6, "match"], [7, "miss"]]);
  assert.deepEqual(check([{ images: 6 }, { images: 7 }]), repeated);
  assert.equal(check({ images: "6" }).status, "miss");
  assert.equal(check({ fast: 0 }).status, "miss");
});

test("单次匹配只接收显式的声明和条件，空对象有效", () => {
  assert.throws(() => match({ match: {} }), /\/groups/);
  assert.throws(() => match({ groups: {} }), /\/match/);
  assert.throws(() => match({ groups: {}, match: {}, status: "all" }), /\/status/);
  assert.deepEqual(match({ groups: {}, match: {} }), { status: "match", groups: [] });
  assert.deepEqual(match({ groups: {}, match: { images: 6 } }), { status: "unknown", groups: [] });
});

test("先校验条件；非法声明不因其他组命中或字段未查询而漏报", () => {
  assert.throws(() => capabilityMatcher([{}, null]), /\/match\/1/);
  assert.throws(() => match({ groups: {}, match: [{ images: 2 }, { images: { max: 6 } }] }), /\/match\/1\/images/);
  const path = "/capabilities/actions/draw";
  const select = capabilityMatcher({ images: 5 });
  assert.throws(() => select([], path), /capabilities\/actions\/draw/);
  assert.throws(() => select({ " ": large }, path), /draw\//);
  assert.throws(() => select({ large: { images: [6] } }, path), /draw\/large\/images/);
  assert.throws(() => select({ large, "other/b": { "x~y": { max: "6" } } }, path), /draw\/other~1b\/x~0y\/max/);
  assert.throws(() => select({ large: { images: { max: 6, min: 1 } } }, path), /draw\/large\/images\/min/);
});
