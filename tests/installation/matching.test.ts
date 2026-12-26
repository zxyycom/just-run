import assert from "node:assert/strict";
import { test } from "node:test";
import { capabilityMatcher, mergeCapabilities } from "../../plugins/manager/matching.ts";

const path = "/capabilities/actions/draw";
const large = { resolution: "4k", images: { max: 6 } };
const small = { resolution: "2k", images: { max: 14 } };

test("12 张与 4K 必须在同一组命中；换序或逐次追加仍保留各组依据", () => {
  const check = (match: unknown) => capabilityMatcher(match, "all")({ large, small }, path);
  const images = { images: 12 }, resolution = { resolution: "4k" };
  const result = check({ ...images, ...resolution });
  assert.equal(result?.status, "miss");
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
  assert.deepEqual(check([resolution, images]), result);
  assert.deepEqual(check([images, resolution]), result);
});

test("组内冲突优先于未知，组间命中优先；缺字段不同于声明 null", () => {
  const select = capabilityMatcher({ images: 6, mode: null }, "all");
  const partial = { large, limited: { images: { max: 4 } } };
  const result = select(partial, path);
  assert.equal(result?.status, "unknown");
  assert.deepEqual(result.groups.map(group => group.status), ["unknown", "miss"]);
  assert.deepEqual(result.groups[0].conditions[1], { field: "mode", requested: null, status: "unknown" });
  assert.equal(select({ ...partial, full: { ...large, mode: null } }, path)?.status, "match");
  assert.deepEqual(select(undefined, path), { status: "unknown", groups: [] });
  assert.deepEqual(capabilityMatcher()(undefined, path), { status: "match", groups: [] });
});

test("同名条件不能互相覆盖；标量与上限都不做隐式类型转换", () => {
  const check = (match: unknown) => capabilityMatcher(match, "all")({ large: { ...large, fast: false } }, path);
  const repeated = check([{ images: 7 }, { images: 6 }]);
  assert.equal(repeated?.status, "miss");
  assert.deepEqual(repeated.groups[0].conditions.map(item => [item.requested, item.status]), [[6, "match"], [7, "miss"]]);
  assert.deepEqual(check([{ images: 6 }, { images: 7 }]), repeated);
  assert.equal(check({ images: "6" })?.status, "miss");
  assert.equal(check({ fast: 0 })?.status, "miss");
});

test("局部覆盖保留其他组和字段，不改写提供方和使用方的声明", () => {
  const provider = { large };
  const override = { large: { images: { max: 4 } } };
  const direct = { small, large: { resolution: "4k", images: { max: 4 } } };
  assert.deepEqual(mergeCapabilities(provider, undefined), provider);
  assert.deepEqual(mergeCapabilities({ ...provider, small }, override), direct);
  assert.deepEqual(mergeCapabilities(provider, { ...override, small }), direct);
  assert.deepEqual(provider, { large: { resolution: "4k", images: { max: 6 } } });
  assert.deepEqual(override, { large: { images: { max: 4 } } });
  assert.deepEqual(mergeCapabilities({ large: { ...large, resolution: "8k" } }, override),
    { large: { resolution: "8k", images: { max: 4 } } });
  assert.deepEqual(mergeCapabilities({ list: [1, 2], mode: false }, { list: [3], mode: null }), { list: [3], mode: null });
});

test("查询先校验条件；所选入口的非法声明不因其他组命中或字段未查询而漏报", () => {
  assert.throws(() => capabilityMatcher({}, "miss"), /\/status/);
  assert.throws(() => capabilityMatcher([{}, null]), /\/match\/1/);
  assert.throws(() => capabilityMatcher([{ images: 2 }, { images: { max: 6 } }]), /\/match\/1\/images/);
  const select = capabilityMatcher({ images: 5 });
  assert.throws(() => select([], path), /capabilities\/actions\/draw/);
  assert.throws(() => select({ "": large }, path), /draw\/.*名称/);
  assert.throws(() => select({ large: null }, path), /draw\/large/);
  assert.throws(() => select({ large: { images: [6] } }, path), /draw\/large\/images/);
  assert.throws(() => select({ large, "a/b": { "x~y": { max: "6" } } }, path), /draw\/a~1b\/x~0y\/max/);
  assert.throws(() => select({ large: { images: { max: 6, min: 1 } } }, path), /draw\/large\/images\/min/);
});
