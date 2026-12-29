import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire, findPackageJSON, isBuiltin, stripTypeScriptTypes } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createScanner, SyntaxKind as K } from "typescript/unstable/ast";
import { object, text } from "@just-run/contracts/values";
import { readJson } from "@just-run/dsl/document";
import { checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { packageName } from "@just-run/sources/package-name";
import { exactVersion } from "@just-run/sources/release";

const controls = new Set([K.IfKeyword, K.WhileKeyword, K.ForKeyword, K.WithKeyword]);
const operands = new Set([
  K.NumericLiteral, K.BigIntLiteral, K.StringLiteral, K.RegularExpressionLiteral, K.NoSubstitutionTemplateLiteral,
  K.TemplateTail, K.ThisKeyword, K.TrueKeyword, K.FalseKeyword, K.NullKeyword, K.PrivateIdentifier,
  K.CloseBracketToken, K.CloseParenToken, K.PlusPlusToken, K.MinusMinusToken,
]);

// 在 Node 擦除类型后定位运行时字面量。由清单或调用方传入的 URL 仍留给运行时加载。
function* specifiers(file: string, code: string) {
  const scanner = createScanner(true, undefined, code);
  const literal = () => ({ text: scanner.getTokenValue(), start: scanner.getTokenStart(), end: scanner.getTokenEnd() });
  function reference(kind: K, commonJS: boolean) {
    let token = scanner.scan();
    if (token === K.StringLiteral && !commonJS) return literal();
    if (kind === K.FromKeyword) return;
    if (token === K.DotToken) {
      if (!commonJS && (scanner.scan() !== K.Identifier || scanner.getTokenValue() !== "meta"
        || scanner.scan() !== K.DotToken)) return;
      if (scanner.scan() !== K.Identifier || scanner.getTokenValue() !== "resolve") return;
      token = scanner.scan();
    }
    if (token !== K.OpenParenToken) return;
    token = scanner.scan();
    if (token !== K.StringLiteral && token !== K.NoSubstitutionTemplateLiteral) return;
    const value = literal();
    token = scanner.scan();
    if (token === K.CloseParenToken || token === K.CommaToken) return value;
  }

  // 只跟踪本仓的 const 绑定和直接调用；ESM 中名为 require 的普通函数不是加载器。
  const cjs = /\.c[jt]s$/.test(file);
  const usesFactory = code.includes("createRequire");
  const loaders: { name: string; depth: number }[] = [];
  function binding() {
    scanner.scan();
    if (!scanner.isIdentifier()) return;
    const name = scanner.getTokenValue();
    if (scanner.scan() === K.EqualsToken && scanner.scan() === K.Identifier
      && scanner.getTokenValue() === "createRequire" && scanner.scan() === K.OpenParenToken) return name;
  }

  const parentheses: ("loader" | "control" | "other")[] = [];
  const braces: ("block" | "template")[] = [];
  let canDivide = false;
  let factory = false;
  let previous = K.EndOfFile;
  for (;;) {
    let kind = scanner.scan();
    if (kind === K.EndOfFile && !braces.length && !parentheses.length) return;
    // 在操作数之后 / 才是除号。控制语句的右括号后可直接开始正则表达式。
    if (!canDivide && (kind === K.SlashToken || kind === K.SlashEqualsToken)) kind = scanner.reScanSlashToken();
    if (kind === K.OpenParenToken) parentheses.push(factory ? "loader" : controls.has(previous) ? "control" : "other");
    const closed = kind === K.CloseParenToken ? parentheses.pop() : undefined;
    if (kind === K.CloseBraceToken && braces.pop() === "template") kind = scanner.reScanTemplateToken(false);
    if (kind === K.OpenBraceToken) braces.push("block");
    if (kind === K.TemplateHead || kind === K.TemplateMiddle) braces.push("template");
    if (kind === K.EndOfFile || kind === K.Unknown || scanner.isUnterminated()) {
      throw new Error(file + "：无法定位模块导入，位置 " + scanner.getTokenStart());
    }
    const member = previous === K.DotToken || previous === K.QuestionDotToken;
    canDivide = closed !== "control" && (member || operands.has(kind)
      || scanner.isIdentifier() && kind !== K.AwaitKeyword && kind !== K.YieldKeyword && kind !== K.OfKeyword);
    factory = !member && kind === K.Identifier && scanner.getTokenValue() === "createRequire";
    if (usesFactory && kind === K.ConstKeyword) {
      const name = scanner.lookAhead(binding);
      if (name) loaders.push({ name, depth: braces.length });
    }
    while (loaders.length && loaders.at(-1)!.depth > braces.length) loaders.pop();
    const commonJS = closed === "loader" || cjs && kind === K.RequireKeyword
      || scanner.isIdentifier() && loaders.some(loader => loader.name === scanner.getTokenValue());
    const from = kind === K.FromKeyword && !braces.length && !parentheses.length;
    if (!member && (kind === K.ImportKeyword || from || commonJS)) {
      const value = scanner.lookAhead(() => reference(kind, commonJS));
      if (value) yield { ...value, commonJS };
    }
    previous = kind;
  }
}

export const emitted = (path: string) => path.replace(/(\.[cm]?)ts$/, "$1js");

// 清单和静态导入采用同一仓库边界，资源集合内统一使用 / 分隔的相对路径。
export function repositoryPath(root: string, file: string) {
  const parts = relativeWithin(root, file)?.split(sep);
  if (!parts?.[0] || parts.some(part => /[:\0]/.test(part) || part.toLowerCase() === "node_modules")) {
    throw new Error(file + "：需要仓库内且不在 node_modules 中的文件");
  }
  return parts.join("/");
}

// 源码安装会合并开发依赖，交付只采用运行声明。本仓用 dev 链接给可选 peer 提供实现。
function runtimeDependency(pkg: Record<string, unknown>, manifest: string, name: string) {
  function declared(group: string) {
    const table = pkg[group];
    if (table === undefined) return;
    if (!object(table)) throw new Error(manifest + " " + group + "：需要依赖表");
    if (Object.hasOwn(table, name)) return text(table[name], manifest + " " + group + "." + name);
  }
  const direct = declared("optionalDependencies") ?? declared("dependencies");
  if (direct) return direct;
  const peer = declared("peerDependencies");
  if (!peer) throw new Error(manifest + "：未声明运行依赖 " + name);
  return peer === "*" ? declared("devDependencies") ?? peer : peer;
}

export async function emitModules(root: string, out: string, entries: Iterable<string>, assets?: ReadonlySet<string>) {
  const files = new Set<string>();
  for (const entry of entries) files.add(resolve(root, entry));
  const packages = new Map<string, Record<string, unknown>>();
  const dependencies = new Map<string, string>();

  function sourcePath(file: string) {
    if (relativeWithin(out, file) !== undefined) throw new Error(file + "：不能从输出目录导入模块");
    return repositoryPath(root, file);
  }

  async function readPackage(manifest: string) {
    const cached = packages.get(manifest);
    if (cached) return cached;
    sourcePath(manifest);
    await checkDirectory(dirname(manifest), root);
    if (!await regularFile(manifest)) throw new Error("缺少包清单：" + manifest);
    const pkg = await readJson(manifest);
    if (!object(pkg)) throw new Error(manifest + "：需要包清单对象");
    // 解析导入只需包身份、导出和依赖表，不把各包的附加元数据保留到整个项目转译结束。
    const { name, exports, dependencies, optionalDependencies, peerDependencies, devDependencies } = pkg;
    const fields = { name, exports, dependencies, optionalDependencies, peerDependencies, devDependencies };
    packages.set(manifest, fields);
    return fields;
  }

  // 只解析本仓的 link: 和简单自引用。不从上层安装猜依赖，也不替 pnpm 选择外部包。
  async function packageTarget(manifest: string, spec: string) {
    const name = packageName(spec.split("/", spec.startsWith("@") ? 2 : 1).join("/"), manifest);
    let pkg = await readPackage(manifest);
    let base = dirname(manifest);
    if (pkg.name !== name) {
      const version = runtimeDependency(pkg, manifest, name);
      if (!version.startsWith("link:")) {
        if (!exactVersion(version)) throw new Error(manifest + "：" + name + " 需要精确版本");
        const prior = dependencies.get(name);
        if (prior && prior !== version) throw new Error(manifest + "：" + name + " 版本冲突 " + prior + " / " + version);
        dependencies.set(name, version);
        return;
      }
      const link = version.slice("link:".length);
      if (!link || isAbsolute(link) || /[:\\]/.test(link)) throw new Error(manifest + "：" + name + " 需要相对链接");
      base = resolve(base, link);
      pkg = await readPackage(join(base, "package.json"));
      if (pkg.name !== name) throw new Error(manifest + "：链接目标与包名不符 " + name);
    }
    const key = "." + spec.slice(name.length);
    const target = object(pkg.exports) ? pkg.exports[key] : key === "." ? pkg.exports : undefined;
    if (typeof target !== "string" || !target.startsWith("./") || /[\\:%?#]/.test(target)
      || /(?:^|\/)(?:\.{1,2}|node_modules)(?:\/|$)/i.test(target.slice(2))) {
      throw new Error(join(base, "package.json") + "：需要包内文件导出 " + spec);
    }
    return resolve(base, target);
  }

  async function transform(file: string) {
    const source = await readFile(file, "utf8");
    const code = /\.[cm]?ts$/.test(file) ? stripTypeScriptTypes(source) : source;
    let manifest: string | undefined;
    let result = "", offset = 0;
    for (const { text, start, end, commonJS } of specifiers(file, code)) {
      if (isBuiltin(text)) continue;
      let target: string, suffix = "";
      if (!/^\.{1,2}\//.test(text)) {
        manifest ??= findPackageJSON(pathToFileURL(file));
        if (!manifest) throw new Error(file + "：找不到所属 package.json");
        const path = await packageTarget(manifest, text);
        if (!path) continue;
        target = path;
      } else if (commonJS) {
        target = createRequire(file).resolve(text);
      } else {
        const url = new URL(text, pathToFileURL(file));
        target = fileURLToPath(url);
        suffix = url.search + url.hash;
      }
      files.add(target);
      const parts = relative(dirname(file), emitted(target)).split(sep);
      const path = (commonJS ? parts : parts.map(encodeURIComponent)).join("/");
      const spec = (path.startsWith("../") ? path : "./" + path) + suffix;
      if (spec === text) continue;
      result += code.slice(offset, start) + JSON.stringify(spec);
      offset = end;
    }
    return result + code.slice(offset);
  }

  // Set 按加入顺序处理新发现的边，循环引用和多个入口共享的模块都只转译一次。
  for (const file of files) {
    const path = sourcePath(file);
    if (basename(file) === "package.json" || /\.d\.[cm]?ts$/.test(file)) {
      throw new Error(file + "：不能把源码包清单或类型声明作为宿主运行模块交付");
    }
    const target = join(out, emitted(path));
    await checkDirectory(dirname(target), out);
    if (!/\.[cm]?[jt]s$/.test(path)) {
      // 只能复用宿主明确交付的资源。其余 JSON 和脚本一样独占写入。
      if (assets?.has(path) && await regularFile(target)) continue;
      if (!path.endsWith(".json")) throw new Error(file + "：导入的资源尚未准备，请检查交付清单");
    }
    await checkDirectory(dirname(file), root);
    if (!await regularFile(file)) throw new Error(file + "：缺少源码模块");
    const data = file.endsWith(".json") ? await readFile(file) : await transform(file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data, { flag: "wx" });
  }
  return Object.fromEntries(dependencies);
}
