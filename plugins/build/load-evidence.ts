import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";
import type * as ts from "typescript/unstable/ast";
import type { API, Checker } from "typescript/unstable/sync";

type Evidence = { external(spec: string): void; unknown(reason: string): void };

function inspect(ast: typeof ts, source: ts.SourceFile, checker: Checker, { external, unknown }: Evidence) {
  const factoryUnknown = "无法确定 createRequire 的依赖";
  const dynamicRequire = "无法确定动态 require 的目标";

  // 按绑定追踪引用，不把同名参数或其他对象的 resolve 当作 Node 工具解析。
  function references(name: ts.Identifier, visit: (use: ts.Node) => void) {
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol || symbol.declarations.length !== 1) return unknown(factoryUnknown);
    for (const ref of checker.getReferencesToSymbolInFile(source.fileName, symbol)) {
      const use = ref.resolve();
      if (!use) unknown(factoryUnknown);
      else if (use !== name && !ast.isTypeQueryNode(use.parent)) visit(use);
    }
  }

  function loader(use: ts.Node, fixedBase: boolean) {
    const access = use.parent;
    const target = ast.isPropertyAccessExpression(access) && access.expression === use && access.name.text === "resolve"
      ? access : use;
    const call = target.parent;
    if (!ast.isCallExpression(call) || call.expression !== target) return unknown(factoryUnknown);
    const [spec] = call.arguments;
    if (!spec || !ast.isStringLiteralLikeNode(spec)) unknown(dynamicRequire);
    else if (fixedBase) external(spec.text);
  }

  function factory(use: ts.Node) {
    const call = use.parent;
    if (!ast.isCallExpression(call) || call.expression !== use) return unknown(factoryUnknown);
    const [base] = call.arguments;
    const fixedBase = !!base && ast.isPropertyAccessExpression(base) && base.name.text === "url"
      && ast.isMetaProperty(base.expression) && base.expression.keywordToken === ast.SyntaxKind.ImportKeyword;
    if (!fixedBase) unknown(factoryUnknown);
    const declaration = call.parent;
    if (ast.isVariableDeclaration(declaration) && declaration.initializer === call && ast.isIdentifier(declaration.name)
      && (declaration.parent.flags & ast.NodeFlags.Const)) {
      references(declaration.name, use => loader(use, fixedBase));
    } else loader(call, fixedBase);
  }

  for (const statement of source.statements) {
    if (!ast.isImportDeclaration(statement) || !ast.isStringLiteral(statement.moduleSpecifier)
      || !["node:module", "module"].includes(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (!clause || clause.phaseModifier === ast.SyntaxKind.TypeKeyword) continue;
    const bindings = clause.namedBindings;
    if (!bindings || !ast.isNamedImports(bindings)) continue;
    for (const binding of bindings.elements) {
      if (!binding.isTypeOnly && (binding.propertyName ?? binding.name).text === "createRequire") {
        references(binding.name, factory);
      }
    }
  }

  function visit(node: ts.Node): void {
    // 命名空间取值和解构没有经过上面的导入绑定核对，只记待查，不猜字面量包名。
    if (ast.isPropertyAccessExpression(node) && node.name.text === "createRequire") unknown(factoryUnknown);
    if (ast.isBindingElement(node)) {
      const key = node.propertyName ?? node.name;
      if (key && (ast.isIdentifier(key) || ast.isStringLiteral(key)) && key.text === "createRequire") unknown(factoryUnknown);
    }
    if (ast.isCallExpression(node)) {
      const target = node.expression;
      const [spec] = node.arguments;
      const fixed = spec && ast.isStringLiteralLikeNode(spec);
      if (ast.isIdentifier(target) && target.text === "createRequire"
        && !checker.getSymbolAtLocation(target)?.declarations.length) unknown(factoryUnknown);
      if (target.kind === ast.SyntaxKind.ImportKeyword && !fixed) unknown("无法确定动态 import 的目标");
      const resolve = ast.isPropertyAccessExpression(target) && target.name.text === "resolve";
      const callee = resolve ? target.expression : target;
      // const 加载器已按绑定处理；这里只补 CommonJS 的全局 require。
      if (ast.isIdentifier(callee) && callee.text === "require" && !checker.getSymbolAtLocation(callee)?.declarations.length) {
        if (!fixed) unknown(dynamicRequire);
        else if (resolve) external(spec.text);
      }
    }
    node.forEachChild(visit);
  }
  visit(source);
}

// 一个报告共用一次编译器会话。只提供已读源码和自建配置，不跟随作者的 tsconfig 或模块解析。
export async function loadEvidence(files: Set<string>, directory: string, report: (file: string) => Evidence) {
  const root = directory.replaceAll("\\", "/");
  const sources = new Map<string, string>();
  const names = new Map<string, string>();
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/i.test(file)) continue;
    try {
      const code = await readFile(file, "utf8");
      // 静态 ESM 导入已有 Bun 证据。保留注释间隔、转义标识符等需要语法树判定的候选。
      if (!/\bimport\s*[(\/]|\brequire\b|\bcreateRequire\b|\\u/.test(code)) continue;
      const name = root + "/" + names.size + extname(file).toLowerCase();
      sources.set(name, code);
      names.set(name, file);
    } catch { report(file).unknown("无法读取源码"); }
  }
  if (!names.size) return;
  const config = root + "/tsconfig.json";
  sources.set(config, JSON.stringify({
    files: [...names.keys()],
    compilerOptions: { allowJs: true, jsx: "preserve", moduleDetection: "force", noLib: true, noResolve: true, types: [] },
  }));
  // 同步 API 要从安装目录启动平台编译器，不能内联到单文件，也不能从受查目录加载工具。
  let api: API | undefined;
  try {
    const load = createRequire(import.meta.url);
    const { API } = load("typescript/unstable/sync") as typeof import("typescript/unstable/sync");
    const ast = load("typescript/unstable/ast") as typeof ts;
    api = new API({ fs: {
      readFile: path => sources.get(path) ?? null,
      fileExists: path => sources.has(path),
      directoryExists: path => path === root,
      getAccessibleEntries: () => ({ files: [], directories: [] }),
      realpath: path => path,
    } });
    using snapshot = api.updateSnapshot({ openProjects: [config] });
    const project = snapshot.getProject(config);
    for (const [name, file] of names) {
      const evidence = report(file);
      try {
        const source = project?.program.getSourceFile(name);
        if (!project || !source || project.program.getSyntacticDiagnostics(name).length) evidence.unknown("无法分析加载表达式");
        else inspect(ast, source, project.checker, evidence);
      } catch { evidence.unknown("无法分析加载表达式"); }
    }
  } catch {
    for (const file of names.values()) report(file).unknown("无法启动 TypeScript 加载分析，请检查工具依赖");
  } finally {
    api?.close();
  }
}
