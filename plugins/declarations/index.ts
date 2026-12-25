// 仅供作者构建时调用。输出是可直接写入动作声明的 JSON，不执行目标模块。
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { Type } from "typescript/unstable/sync";
import { child, object, type Json } from "../../packages/runtime/core/model.ts";

type Schema = Record<string, Json>;

export default function declarations(input: unknown) {
  if (!object(input) || typeof input.file !== "string" || !input.file.endsWith(".ts")
    || typeof input.export !== "string" || !input.export.trim()) {
    throw new Error("声明生成需要 file（.ts 或 .d.ts）和 export（导出名）");
  }
  const file = resolve(input.file);
  const name = input.export;
  const at = input.file + "#" + name;
  // 只在生成声明时从作者项目或当前工具的开发依赖加载编译器。
  const require = createRequire(import.meta.url);
  const compiler = require.resolve("typescript/unstable/sync", { paths: [dirname(file), import.meta.dirname] });
  const { API, SignatureKind, SymbolFlags, TypeFlags }: typeof import("typescript/unstable/sync") = require(compiler);
  const api = new API();
  try {
    using snapshot = api.updateSnapshot({ openFiles: [file] });
    const project = snapshot.getDefaultProjectForFile(file);
    if (!project) throw new Error(at + "：无法打开声明文件");
    const { checker, program } = project;
    const source = program.getSourceFile(file);
    if (!source || program.getSyntacticDiagnostics(file).length) throw new Error(at + "：文件缺失或语法错误");
    const module = checker.getSymbolAtLocation(source);
    const entry = module && checker.getExportsOfModule(module).find(s => s.name === name);
    if (!entry) throw new Error(at + "：未找到导出");
    const symbol = entry.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(entry) : entry;
    const callbacks: Record<string, { schema: Schema; resultSchema: Schema }> = {};
    const help = new Map<string, string>();
    const parents = new Set<Type>();

    function convert(type: Type | undefined, path: string, allowCallbacks: boolean, optional = false): Schema {
      function unsupported(): never {
        throw new Error(at + path + "：无法转换 " + (type ? checker.typeToString(type) : "未知类型"));
      }
      if (!type || parents.has(type)) return unsupported();
      if (type.flags & TypeFlags.String) return { type: "string" };
      if (type.flags & TypeFlags.Number) return { type: "number" };
      if (type.flags & TypeFlags.Boolean) return { type: "boolean" };
      if (type.flags & TypeFlags.Null) return { type: "null" };
      if (type.isLiteralType() && typeof type.value !== "bigint") return { const: type.value };
      if (type.isUnionType()) {
        const types = type.getTypes().filter(t => !optional || !(t.flags & TypeFlags.Undefined));
        if (types.length === 1) return convert(types[0], path, allowCallbacks, optional);
        return { anyOf: types.map(t => convert(t, path, false)) };
      }
      if (!type.isObjectType() || checker.isTupleType(type)) return unsupported();
      parents.add(type);
      try {
        if (checker.isArrayType(type) && type.isTypeReference()) {
          return { type: "array", items: convert(checker.getTypeArguments(type)[0], child(path, "*"), allowCallbacks) };
        }
        const signatures = checker.getSignaturesOfType(type, SignatureKind.Call);
        if (signatures.length) {
          const [signature] = signatures;
          const params = signature.getParameters();
          if (!allowCallbacks || !path || signatures.length !== 1 || params.length !== 1 || signature.hasRestParameter) {
            return unsupported();
          }
          const argument = checker.getParameterType(signature, 0);
          const output = checker.getReturnTypeOfSignature(signature);
          if (!argument || !output) return unsupported();
          let result = output;
          if (result?.isTypeReference() && result.getSymbol()?.name === "Promise") {
            [result] = checker.getTypeArguments(result);
          }
          callbacks[path] = {
            schema: convert(argument, path + " 输入", false),
            resultSchema: convert(result, path + " 返回", false),
          };
          // 类型别名本身不足以说明如何传参，帮助中展开回调签名。
          const param = params[0].name + ": " + checker.typeToString(argument, source);
          help.set(path, "(" + param + ") => " + checker.typeToString(output, source));
          return { type: "object" };
        }
        if (checker.getIndexInfosOfType(type).length || checker.getSignaturesOfType(type, SignatureKind.Construct).length) {
          return unsupported();
        }
        const required: string[] = [];
        const properties = Object.fromEntries(checker.getPropertiesOfType(type).map(field => {
          const key = child(path, field.name);
          const optional = !!(field.flags & SymbolFlags.Optional);
          if (!optional) required.push(field.name);
          const value = checker.getTypeOfSymbol(field);
          const doc = checker.getDocumentationCommentOfSymbol(field);
          const schema = convert(value, key, allowCallbacks, optional);
          if (doc) schema.description = doc;
          if (allowCallbacks && value) {
            const label = help.get(key) ?? checker.typeToString(value, source);
            help.set(key, (optional ? "可选 " : "") + label + (doc && " — " + doc));
          }
          return [field.name, schema];
        }));
        return { type: "object", properties, required, additionalProperties: false };
      } finally {
        parents.delete(type);
      }
    }

    const schema = convert(checker.getDeclaredTypeOfSymbol(symbol), "", true);
    const lines = [name, checker.getDocumentationCommentOfSymbol(symbol), ...Array.from(help, ([key, text]) => key + ": " + text)];
    return { schema, slots: Object.keys(callbacks), callbacks, help: lines.filter(Boolean).join("\n") };
  } finally {
    api.close();
  }
}
