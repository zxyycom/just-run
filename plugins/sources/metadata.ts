import { asJson } from "@just-run/contracts/json";
import { text } from "@just-run/contracts/values";

// 保留原字段供发行清单和锁使用；旧单数即使本身是数组，也只是一个输入。
export function exampleFields(spec: { example?: unknown; examples?: unknown }, at: string) {
  const example = spec.example === undefined ? undefined : asJson(spec.example, at + ".example");
  if (spec.examples === undefined) return { example };
  if (!Array.isArray(spec.examples)) throw new Error(at + ".examples：需要示例数组");
  return { example, examples: spec.examples.map((value, i) => asJson(value, at + ".examples[" + i + "]")) };
}

export function entryInfo(spec: Record<string, unknown>, manifest: Record<string, unknown>, at: string) {
  const description = spec.description ?? manifest.description;
  const fields = spec.example === undefined && spec.examples === undefined ? manifest : spec;
  return {
    description: description === undefined ? "" : text(description, at + ".description"),
    ...exampleFields(fields, at),
    help: spec.help === undefined || spec.help === "" ? undefined : text(spec.help, at + ".help"),
  };
}
