import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { readDocument } from "../../src/config.ts";
import { isStringArray, object } from "../../src/model.ts";

// Bun 不会把变量 import 和 createRequire 的加载结果记为依赖。按源文件的语法标记检查，
// 不搜索字符串或注释，也不执行作者代码。无法静态确定的加载要求作者改为显式导入。
export async function checkLoads(file: string, moved: boolean) {
  if (!/\.[cm]?[jt]s$/i.test(file)) return;
  const code = await readFile(file, "utf8");
  // 普通入口和只有静态导入的模块不需要加载 TypeScript。注释和转义交给词法器判定。
  if (!/\bimport\s*[(./]|\bcreateRequire\b|\\u/.test(code)) return;
  const { createScanner, SyntaxKind: K } = await import("typescript/unstable/ast");
  const scanner = createScanner(true, undefined, code);
  const beforeRegex = new Set([K.EqualsToken, K.OpenParenToken, K.OpenBracketToken, K.CommaToken,
    K.AmpersandAmpersandToken, K.BarBarToken, K.ExclamationToken, K.QuestionToken, K.SemicolonToken,
    K.ReturnKeyword, K.ColonToken, K.EqualsGreaterThanToken, K.EndOfFile]);
  const templates: number[] = [];
  // 宿主通过 node:url 把运行时传入的文件转换成 URL 后加载。仅接受显式的
  // pathToFileURL(file).href 和同一写法保存到 const 后的 .href，不放行 import(name)。
  const urls = new Set<string>();
  let fileURL = false;
  function identifier(name: string) {
    return scanner.scan() === K.Identifier && scanner.getTokenValue() === name;
  }
  function fileCall() {
    return fileURL && scanner.getTokenValue() === "pathToFileURL" && scanner.scan() === K.OpenParenToken
      && scanner.scan() === K.Identifier && scanner.scan() === K.CloseParenToken;
  }
  function moduleArgument() {
    const arg = scanner.scan();
    if (arg === K.StringLiteral || arg === K.NoSubstitutionTemplateLiteral) {
      const end = scanner.scan();
      return end === K.CloseParenToken || end === K.CommaToken;
    }
    return arg === K.Identifier && (urls.has(scanner.getTokenValue()) || fileCall())
      && scanner.scan() === K.DotToken && identifier("href") && scanner.scan() === K.CloseParenToken;
  }
  let depth = 0;
  let previous = K.EndOfFile;
  let end = -1;
  for (let token = scanner.scan(); token !== K.EndOfFile; token = scanner.scan()) {
    if (token === K.SlashToken && beforeRegex.has(previous)) {
      token = scanner.reScanSlashToken();
    }
    // 单独使用词法器时，不允许无法识别的输入令游标停在同一位置。
    if (scanner.getTokenEnd() <= end) throw new Error(file + "：无法静态分析模块依赖，位置 " + end);
    end = scanner.getTokenEnd();
    previous = token;
    if (token === K.TemplateHead) templates.push(depth);
    if (token === K.OpenBraceToken) depth++;
    if (token === K.CloseBraceToken) {
      if (templates.at(-1) === depth) {
        if (scanner.reScanTemplateToken(false) === K.TemplateTail) templates.pop();
      } else depth--;
    }
    if (token === K.Identifier && scanner.getTokenValue() === "createRequire") {
      throw new Error(file + "：无法静态收集 createRequire 的依赖，请改用静态 import 或声明 resources 并显式读取");
    }
    if (fileURL && token === K.ConstKeyword) scanner.lookAhead(() => {
      if (scanner.scan() !== K.Identifier) return;
      const name = scanner.getTokenValue();
      if (scanner.scan() === K.EqualsToken && scanner.scan() === K.Identifier && fileCall()) urls.add(name);
    });
    if (token !== K.ImportKeyword) continue;
    scanner.lookAhead(() => {
      const next = scanner.scan();
      if (next === K.OpenBraceToken && identifier("pathToFileURL")
        && scanner.scan() === K.CloseBraceToken && scanner.scan() === K.FromKeyword && scanner.scan() === K.StringLiteral
        && scanner.getTokenValue() === "node:url") fileURL = true;
      if (next === K.OpenParenToken && !moduleArgument()) {
        throw new Error(file + "：无法确定动态 import 的依赖，请使用字面量模块路径");
      }
      if (moved && next === K.DotToken && identifier("meta")) {
        throw new Error(file + "：合并会改变 import.meta 的资源定位，请在入口同目录读取资源或在构建前内联");
      }
    });
  }
}

// 普通包只转换包内模块，保留由包管理器解析的导入；独立入口不能留下非 Node 依赖。
export async function compile(base: string, main: string, target: string, source: string, mode: "mini" | "package" = "mini") {
  try {
    await promisify(execFile)("bun", [
      "--no-env-file", "build", main, "--target=node", "--format=esm",
      mode === "mini" ? "--minify" : "--packages=external",
      "--outfile=" + target, "--metafile=" + target + ".json",
    ], { cwd: base, windowsHide: true });
  } catch (error) {
    // Bun 的完整 stderr 可能包括作者源码，只带回可定位的导入名。
    const missing = object(error) && typeof error.stderr === "string"
      ? /^error: Could not resolve:? ["']([@\w./+-]+)["']/m.exec(error.stderr)?.[1] : undefined;
    const reason = missing ? "无法解析依赖 " + missing
      : object(error) && error.code === "ENOENT" ? "找不到 Bun" : "请检查入口、语法与依赖";
    throw new Error(source + "：Bun 构建失败，" + reason, { cause: error });
  }
  const report = await readDocument(target + ".json");
  if (!object(report) || !object(report.outputs) || !object(report.inputs)) throw new Error(source + "：无效的 Bun 报告");
  const external = new Set<string>();
  let convert = false;
  for (const [file, input] of Object.entries(report.inputs)) {
    if (!object(input) || !Array.isArray(input.imports)) throw new Error(source + "：无效的 Bun 输入 " + file);
    // Node 在 node_modules 中不擦除类型，ESM 也不会像 Bun 一样自动补全相对导入的扩展名。
    if (/\.[cm]?ts$/i.test(file)) convert = true;
    for (const item of input.imports) {
      if (!object(item) || typeof item.path !== "string") throw new Error(source + "：无效的 Bun 导入 " + file);
      if (!item.external) {
        if (mode === "package" && item.kind !== "require-call" && typeof item.original === "string"
          && resolve(base, dirname(file), item.original) !== resolve(base, item.path)) convert = true;
        continue;
      }
      if (isBuiltin(item.path)) continue;
      if (!/^[@\w./+-]+$/.test(item.path)) throw new Error(source + "：" + file + " 包含不支持的外部依赖");
      if (mode === "mini") throw new Error(source + "：" + file + " 仍需外部依赖 " + item.path + "，无法独立运行");
      external.add(item.path);
    }
  }
  const outputs = Object.values(report.outputs);
  const out = outputs[0];
  if (outputs.length !== 1 || !object(out) || !object(out.inputs) || !isStringArray(out.exports)
    || typeof out.entryPoint !== "string") throw new Error(source + "：需要单文件 ESM 制品，请检查非 JS 依赖");
  const entry = report.inputs[out.entryPoint];
  // Bun 的报告不列出 CommonJS 包装器产生的默认导出。
  if (object(entry) && entry.format === "cjs" && !out.exports.includes("default")) out.exports.push("default");
  return { inputs: Object.keys(mode === "mini" ? out.inputs : report.inputs), exports: out.exports,
    entry, entryPoint: out.entryPoint, external, convert };
}
