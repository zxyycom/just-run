import assert from "node:assert/strict";
import { test } from "node:test";
import { capabilityMatcher, mergeCapabilities } from "../../plugins/manager/matching.ts";

const path = "/capabilities/actions/draw";
const large = { resolution: "4k", images: { max: 6 } };
const small = { resolution: "2k", images: { max: 14 } };

test("12 张与 4K 必须在同一组命中；换序或逐次追加仍保留各组依据", () => {
  const studios = { A: { large, small }, B: { large: { ...large, images: { max: 14 } } }, C: undefined };
  function search(match: unknown, status?: string) {
    const select = capabilityMatcher(match, status);
    return Object.entries(studios).flatMap(([name, groups]) => {
      const result = select(groups, path);
      return result ? [{ name, ...result }] : [];
    });
  }
  const images = { images: 12 }, resolution = { resolution: "4k" };
  const both = { ...images, ...resolution };
  assert.deepEqual(search(both).map(row => row.name), ["B"]);
  assert.deepEqual(search(both, "unknown"), [{ name: "C", status: "unknown", groups: [] }]);
  const all = search(both, "all");
  assert.deepEqual(all.map(row => [row.name, row.status]), [["A", "miss"], ["B", "match"], ["C", "unknown"]]);
  assert.deepEqual(all[0].groups, [
    { name: "large", status: "miss", conditions: [
      { field: "images", requested: 12, declared: { max: 6 }, status: "miss" },
      { field: "resolution", requested: "4k", declared: "4k", status: "match" },
    ] },
    { name: "small", status: "miss", conditions: [
      { field: "images", requested: 12, declared: { max: 14 }, status: "match" },
      { field: "resolution", requested: "4k", declared: "2k", status: "miss" },
    ] },
  ]);
  assert.deepEqual(search([resolution, images], "all"), all);
  assert.deepEqual(search([images, resolution], "all"), all);
});

test("组内冲突优先于未知，组间命中优先；缺字段不同于声明 null", () => {
  const select = capabilityMatcher({ images: 6, mode: null }, "all");
  const partial = { large, limited: { images: { max: 4 } } };
  const result = select(partial, path);
  assert.equal(result?.status, "unknown");
  assert.deepEqual(result.groups.map(group => group.status), ["unknown", "miss"]);
  assert.deepEqual(result.groups[0].conditions[1], { field: "mode", requested: null, status: "unknown" });
  assert.equal(select({ ...partial, full: { ...large, mode: null } }, path)?.status, "match");
  assert.deepEqual(capabilityMatcher()(undefined, path), { status: "match", groups: [] });
});

test("同名条件不能互相覆盖；标量与上限都不做隐式类型转换", () => {
  const check = (match: unknown) => capabilityMatcher(match, "all")({ large: { ...large, fast: false } }, path);
  const repeated = check([{ images: 7 }, { images: 6 }]);
  assert.equal(repeated?.status, "miss");
  assert.deepEqual(repeated.groups[0].conditions.map(item => item.status), ["match", "miss"]);
  assert.deepEqual(check([{ images: 6 }, { images: 7 }]), repeated);
  assert.equal(check({ images: "6" })?.status, "miss");
  assert.equal(check({ fast: 0 })?.status, "miss");
});

test("一个别名局部改上限不影响另一个；补充和上游变化等同于直接给出生效组", () => {
  const provider = { large };
  const override = { large: { images: { max: 4 } } };
  const five = capabilityMatcher({ images: 5 });
  assert.equal(five(mergeCapabilities(provider, override), path), undefined);
  assert.equal(five(mergeCapabilities(provider, undefined), path)?.status, "match");
  const direct = { small, large: { resolution: "4k", images: { max: 4 } } };
  const merged = mergeCapabilities({ ...provider, small }, override);
  assert.deepEqual(merged, direct);
  assert.deepEqual(mergeCapabilities(provider, { ...override, small }), direct);
  assert.deepEqual(mergeCapabilities({ large: { ...large, resolution: "8k" } }, override),
    { large: { resolution: "8k", images: { max: 4 } } });
  const fourK = capabilityMatcher({ resolution: "4k" });
  assert.equal(fourK(direct, path)?.status, "match");
  assert.deepEqual(fourK(merged, path), fourK(direct, path));
  assert.equal(fourK({ small }, path), undefined);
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
