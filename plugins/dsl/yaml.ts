import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";
import type { Json } from "@just-run/contracts";
import { documentValue } from "./document-value.ts";

export default function parseYaml(text: Json): Json {
  if (typeof text !== "string") throw new Error("YAML 需要文本输入");
  return documentValue(parseYamlDocument(text));
}

// 请求和工具锁共享 YAML 语法及键约束，结构和规模由消费方检查。
export function parseYamlDocument(text: string): unknown {
  const doc = parseDocument(text, {
    prettyErrors: false, schema: "core", resolveKnownTags: false, uniqueKeys: false,
  });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem?.code === "MULTIPLE_DOCS") throw new Error("YAML 请求只允许单个文档");
  if (problem) throw new Error("YAML 位置 " + problem.pos[0] + "：语法或标签无效");
  if (!doc.contents || doc.directives.yaml.version !== "1.2") throw new Error("需要一份 YAML 1.2 文档");

  visit(doc, {
    Node(_, node) {
      if (isAlias(node) || node.anchor || node.tag) throw new Error("YAML 不支持别名、锚点或显式标签");
      if (!isMap(node)) return;
      // 在转成普通对象之前线性检查，避免宽映射逐对比较。
      const names = new Set<string>();
      for (const { key } of node.items) {
        if (!isScalar(key) || typeof key.value !== "string") throw new Error("YAML 对象键必须是字符串");
        if (names.has(key.value)) throw new Error("YAML 位置 " + key.range?.[0] + "：重复键");
        names.add(key.value);
      }
    },
  });
  return doc.toJS({ maxAliasCount: 0 });
}
