import * as v from "valibot";

export const finiteNumber = v.pipe(v.number(), v.finite());
export const probability = v.pipe(v.number(), v.minValue(0), v.maxValue(1));

// Valibot 的 object/record 也能遍历数组；JSON 映射不能用数组代替。
export const jsonObject = v.custom<Record<string, unknown>>(value =>
  !!value && typeof value === "object" && !Array.isArray(value)
);
