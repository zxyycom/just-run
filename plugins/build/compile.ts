import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import type { SyntaxKind } from "typescript/unstable/ast";
import { readJson } from "@just-run/dsl/document";
import { isStringArray, object } from "@just-run/contracts/values";

// Bun 的依赖表不包含变量 import/require。只检查源文件中的加载表达式，不执行作者代码。
// 制品检查允许宿主明确传入加载路径；依赖审阅另行收集静态证据。
export async function checkLoads(file: string, moved: boolean, mode: "build" | "library" = "build") {
  if (!/\.[cm]?[jt]s$/i.test(file) && !(mode !== "build" && /\.[jt]sx$/i.test(file))) return;
  const code = await readFile(file, "utf8");
  // 普通入口和只有静态导入的模块不需要加载 TypeScript。注释和转义交给词法器判定。
  if (!/\b(?:import|require)\s*[(./]|\bcreateRequire\b|\\u/.test(code)) return;
  const { createScanner, SyntaxKind: K } = await import("typescript/unstable/ast");
  const scanner = createScanner(true, undefined, code);
  // 独立词法器需要调用者区分正则和除号，并在模板插值结束时恢复模板扫描。
  const beforeRegex = new Set([K.EqualsToken, K.OpenParenToken, K.OpenBracketToken, K.CommaToken,
    K.AmpersandAmpersandToken, K.BarBarToken, K.ExclamationToken, K.QuestionToken, K.SemicolonToken,
    K.ReturnKeyword, K.ColonToken, K.EqualsGreaterThanToken, K.EndOfFile, K.TemplateHead, K.TemplateMiddle]);
  const control = new Set([K.IfKeyword, K.WhileKeyword, K.ForKeyword, K.WithKeyword]);
  const parentheses: boolean[] = [];
  let statement = false;
  const templates: number[] = [];
  const scopes = [new Set<string>()];
  function next(previous: SyntaxKind) {
    const start = scanner.getTokenEnd();
    let token = scanner.scan();
    if ((token === K.SlashToken || token === K.SlashEqualsToken) && (statement || beforeRegex.has(previous))) {
      token = scanner.reScanSlashToken();
    }
    // 控制语句的右括号之后可以是正则；普通调用之后的斜杠仍是除号。
    if (token === K.OpenParenToken) parentheses.push(control.has(previous));
    statement = token === K.CloseParenToken && parentheses.pop() === true;
    if (token === K.TemplateHead) templates.push(scopes.length);
    if (token === K.OpenBraceToken) scopes.push(new Set());
    if (token === K.CloseBraceToken) {
      if (templates.at(-1) === scopes.length) {
        token = scanner.reScanTemplateToken(false);
        if (token === K.TemplateTail) templates.pop();
      } else scopes.pop();
    }
    if (token !== K.EndOfFile && scanner.getTokenEnd() <= start) {
      throw new Error(file + "：无法静态分析模块依赖，位置 " + start);
    }
    return token;
  }

  // 宿主可加载运行时传入的文件。只认 node:url 的具名导入和当前作用域内
  // 由它直接构造的 URL，不把别处的同名变量或任意 .href 当成文件 URL。
  const converters = new Set<string>();
  function urlImport() {
    const names: string[] = [];
    let token = scanner.scan();
    while (token !== K.CloseBraceToken) {
      if (token === K.EndOfFile || token === K.Unknown) return;
      const typeOnly = token === K.TypeKeyword;
      if (typeOnly) scanner.scan();
      const imported = scanner.getTokenValue();
      let local = imported;
      token = scanner.scan();
      if (token === K.AsKeyword) {
        scanner.scan();
        local = scanner.getTokenValue();
        token = scanner.scan();
      }
      if (!typeOnly && imported === "pathToFileURL") names.push(local);
      if (token === K.CommaToken) token = scanner.scan();
    }
    if (names.length && scanner.scan() === K.FromKeyword && scanner.scan() === K.StringLiteral
      && scanner.getTokenValue() === "node:url") {
      for (const name of names) converters.add(name);
    }
  }
  function fileCall(name: string) {
    return converters.has(name) && scanner.scan() === K.OpenParenToken
      && scanner.scan() === K.Identifier && scanner.scan() === K.CloseParenToken;
  }
  function urlDeclaration() {
    if (scanner.scan() !== K.Identifier) return;
    const name = scanner.getTokenValue();
    if (scanner.scan() !== K.EqualsToken || scanner.scan() !== K.Identifier || !fileCall(scanner.getTokenValue())) return;
    const end = scanner.scan();
    if (end === K.SemicolonToken || end === K.CommaToken || end === K.EndOfFile || scanner.hasPrecedingLineBreak()) {
      scopes[scopes.length - 1].add(name);
    }
  }
  function moduleArgument(dynamicImport: boolean) {
    const arg = scanner.scan();
    if (arg === K.StringLiteral || arg === K.NoSubstitutionTemplateLiteral) {
      const end = scanner.scan();
      return end === K.CloseParenToken || end === K.CommaToken;
    }
    if (!dynamicImport || arg !== K.Identifier) return false;
    const name = scanner.getTokenValue();
    return (scopes.some(scope => scope.has(name)) || fileCall(name))
      && scanner.scan() === K.DotToken && scanner.scan() === K.Identifier && scanner.getTokenValue() === "href"
      && scanner.scan() === K.CloseParenToken;
  }

  // 单文件库可以把制品自身作为子进程入口。仅允许直接导出文件名，不放行相对资源定位。
  let selfExport = -1;
  function exportedFile() {
    if (scanner.scan() === K.ConstKeyword && scanner.scan() === K.Identifier && scanner.scan() === K.EqualsToken
      && scanner.scan() === K.ImportKeyword) selfExport = scanner.getTokenEnd();
  }
  for (let previous = K.EndOfFile, token = next(previous); token !== K.EndOfFile; previous = token, token = next(previous)) {
    if (mode === "library" && token === K.ExportKeyword) scanner.lookAhead(exportedFile);
    if (token === K.Identifier && scanner.getTokenValue() === "createRequire") {
      throw new Error(file + "：无法静态收集 createRequire 的依赖，请改用静态 import 或声明 resources 并显式读取");
    }
    if (converters.size && token === K.ConstKeyword) scanner.lookAhead(urlDeclaration);
    if (previous === K.DotToken || previous === K.QuestionDotToken) continue;
    const dynamicImport = token === K.ImportKeyword;
    if (!dynamicImport && token !== K.RequireKeyword) continue;
    const self = scanner.getTokenEnd() === selfExport;
    scanner.lookAhead(() => {
      let kind = scanner.scan();
      if (dynamicImport && kind === K.OpenBraceToken) return urlImport();
      if (!dynamicImport && kind === K.DotToken && scanner.scan() === K.Identifier && scanner.getTokenValue() === "resolve") {
        kind = scanner.scan();
      }
      if (kind === K.OpenParenToken && !moduleArgument(dynamicImport)) {
        throw new Error(file + "：无法确定动态 " + (dynamicImport ? "import" : "require") + " 的依赖，请使用字面量模块路径");
      }
      if (moved && dynamicImport && kind === K.DotToken && scanner.scan() === K.Identifier && scanner.getTokenValue() === "meta") {
        if (self && scanner.scan() === K.DotToken && scanner.scan() === K.Identifier && scanner.getTokenValue() === "filename"
          && [K.SemicolonToken, K.EndOfFile].includes(scanner.scan())) return;
        throw new Error(file + "：合并会改变 import.meta 的资源定位，请在入口同目录读取资源或在构建前内联");
      }
    });
  }
}

// Bun 把已解析的 require.resolve 写成构建机的绝对路径。
export function checkBundledResolve(source: string, importer?: string) {
  if (importer) {
    throw new Error(source + "：" + importer + " 合并后无法保留 require.resolve 的路径，请改用静态导入或 resources");
  }
}

// 包构建默认保留外部导入；传入外置名单时，由打包方核对其余导入的实际来源。
export async function compile(base: string, main: string, target: string, source: string,
  profile: "mini" | "builder" | "package" | "library" = "mini", packageExternals?: string[], tsconfig?: string) {
  const mode = profile === "library" ? "package" : profile === "builder" ? "mini" : profile;
  const flags = mode === "mini" ? ["--minify"]
    : packageExternals === undefined ? ["--packages=external"]
    : packageExternals.flatMap(name => ["--external=" + name, "--external=" + name + "/*"]);
  try {
    await promisify(execFile)("bun", [
      "--no-env-file", ...(profile === "library" ? ["--no-install", "--no-macros"] : []),
      ...(tsconfig ? ["--tsconfig-override=" + tsconfig] : []),
      "build", main, "--target=node", "--format=esm", ...flags,
      ...(profile === "mini" ? ["--define=__JR_FIXED_MINI__=true"] : []),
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
  const report = await readJson(target + ".json").catch((cause: unknown) => {
    const reason = cause instanceof Error ? cause.message : "无法读取或解析";
    throw new Error(source + " 的 Bun 报告：" + reason, { cause });
  });
  if (!object(report) || !object(report.outputs) || !object(report.inputs)) {
    throw new Error(source + "：Bun 报告的 inputs 和 outputs 必须是对象");
  }
  const outputs = Object.values(report.outputs);
  const out = outputs[0];
  if (outputs.length !== 1 || !object(out) || !object(out.inputs) || !isStringArray(out.exports)
    || typeof out.entryPoint !== "string") throw new Error(source + "：需要单文件 ESM 制品，请检查非 JS 依赖");
  const external = new Set<string>();
  const externalImports: Array<{ from: string; spec: string }> = [];
  const bundledImports: Array<{ from: string; spec: string; to: string }> = [];
  const inputs: string[] = [];
  const omitted: string[] = [];
  let convert = false;
  let bundledResolve: string | undefined;
  let inputNumber = 0;
  for (const [file, input] of Object.entries(report.inputs)) {
    // 报告中的键可能很长，按输入顺序定位格式错误。
    inputNumber++;
    if (!object(input) || !Array.isArray(input.imports)) {
      throw new Error(source + "：Bun 报告 inputs 第 " + inputNumber + " 项的 imports 必须是数组");
    }
    const emitted = out.inputs[file];
    // 独立包不执行被完全裁掉的模块。包内的 JS 原件则仍由 Node 沿导入图加载。
    const dropped = mode === "mini" && file !== out.entryPoint
      && (emitted === undefined || object(emitted) && emitted.bytesInOutput === 0);
    if (dropped) omitted.push(file);
    else inputs.push(file);
    // Node 在 node_modules 中不擦除类型，ESM 也不会像 Bun 一样自动补全相对导入的扩展名。
    if (/\.[cm]?ts$/i.test(file)) convert = true;
    for (let i = 0; i < input.imports.length; i++) {
      const item: unknown = input.imports[i];
      if (!object(item) || typeof item.path !== "string") {
        throw new Error(source + "：Bun 报告 inputs 第 " + inputNumber + " 项的 imports[" + i + "].path 必须是字符串");
      }
      // 被裁掉的具名导入可能只留下已解析的导入边，没有独立的 inputs 条目。
      if (mode === "mini" && !item.external && typeof item.original === "string" && !Object.hasOwn(report.inputs, item.path)) {
        omitted.push(item.path);
      }
      if (dropped) continue;
      if (!item.external) {
        if (mode === "package" && packageExternals !== undefined && typeof item.original === "string") {
          bundledImports.push({ from: file, spec: item.original, to: item.path });
        }
        if (item.kind === "require-resolve") bundledResolve = file;
        else if (mode === "package" && item.kind !== "require-call" && typeof item.original === "string") {
          // Bun 可直接导入数据（包括未标注类型的 JSON），不代表 Node 能加载原始 ESM。
          if (!/\.[cm]?js$/i.test(item.path) || resolve(base, dirname(file), item.original) !== resolve(base, item.path)) {
            convert = true;
          }
        }
        continue;
      }
      if (isBuiltin(item.path)) continue;
      if (!/^[@\w./+-]+$/.test(item.path)) throw new Error(source + "：" + file + " 包含不支持的外部依赖");
      if (mode === "mini") throw new Error(source + "：" + file + " 仍需外部依赖 " + item.path + "，无法独立运行");
      external.add(item.path);
      externalImports.push({ from: file, spec: item.path });
    }
  }
  if (mode === "mini" || convert) checkBundledResolve(source, bundledResolve);
  const entry = report.inputs[out.entryPoint];
  if (!object(entry) || !Array.isArray(entry.imports)) throw new Error(source + "：无效的 Bun 入口");
  // Bun 的报告不列出 CommonJS 包装器产生的默认导出。
  if (entry.format === "cjs" && !out.exports.includes("default")) out.exports.push("default");
  return { inputs, omitted, exports: out.exports,
    standalone: !entry.imports.length, entryPoint: out.entryPoint, external, externalImports, bundledImports, convert, bundledResolve };
}
