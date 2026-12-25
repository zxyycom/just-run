import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";
import type * as ts from "typescript/unstable/ast";
import type { API, Checker } from "typescript/unstable/sync";

type Evidence = {
  external(spec: string, standardResolve?: boolean): void;
  unknown(reason: string): void;
  checked(): void;
};

function inspect(ast: typeof ts, source: ts.SourceFile, checker: Checker, { external, unknown }: Evidence) {
  const factoryUnknown = "无法确定 createRequire 的依赖";
  const dynamicRequire = "无法确定动态 require 的目标";

  // 按绑定追踪引用，不把同名参数或其他对象的 resolve 当作 Node 工具解析。
  function references(name: ts.Identifier, visit: (use: ts.Node) => void) {
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol || symbol.declarations.length !== 1) return unknown(factoryUnknown);
    for (const ref of checker.getReferencesToSymbolInFile(source.fileName, symbol)) {
      const use = ref.resolve();
      if (!use) { unknown(factoryUnknown); continue; }
      if (use === name) continue;
      // typeof load.resolve 的直接父节点是限定名。类型查询和类型导出都不会调用加载器。
      let parent = use.parent;
      while (ast.isQualifiedName(parent)) parent = parent.parent;
      if (ast.isTypeQueryNode(parent)) continue;
      if (ast.isExportSpecifier(parent)) {
        const declaration = parent.parent.parent;
        if (parent.isTypeOnly || ast.isExportDeclaration(declaration) && declaration.isTypeOnly) continue;
      }
      visit(use);
    }
  }

  function member(node: ts.Node, key: string) {
    if (ast.isPropertyAccessExpression(node) && node.name.text === key) return node.expression;
    if (ast.isElementAccessExpression(node) && ast.isStringLiteralLikeNode(node.argumentExpression)
      && node.argumentExpression.text === key) return node.expression;
  }

  // 括号和类型断言不改变运行时的加载器和实参。
  function outer(node: ts.Node) {
    while (ast.isOuterExpression(node.parent) && node.parent.expression === node) node = node.parent;
    return node;
  }

  function literal(call: ts.CallExpression) {
    const [first] = call.arguments;
    const spec = first && ast.skipOuterExpressions(first);
    if (spec && ast.isStringLiteralLikeNode(spec)) return spec.text;
  }

  function loader(use: ts.Node, base: "global" | "module" | "unknown") {
    const value = outer(use);
    const access = value.parent;
    const target = member(access, "resolve") === value ? outer(access) : value;
    const call = target.parent;
    if (!ast.isCallExpression(call) || call.expression !== target) return unknown(factoryUnknown);
    const spec = literal(call);
    if (spec === undefined) unknown(dynamicRequire);
    else if (base !== "unknown") {
      const standardResolve = base === "global" && ast.isPropertyAccessExpression(access) && call.arguments.length === 1;
      external(spec, standardResolve);
    }
  }

  function factory(use: ts.Node) {
    use = outer(use);
    const call = use.parent;
    if (!ast.isCallExpression(call) || call.expression !== use) return unknown(factoryUnknown);
    const [base] = call.arguments;
    const meta = base && member(ast.skipOuterExpressions(base), "url");
    const origin = meta && ast.isMetaProperty(meta) && meta.keywordToken === ast.SyntaxKind.ImportKeyword ? "module" : "unknown";
    if (origin === "unknown") unknown(factoryUnknown);
    const value = outer(call);
    const declaration = value.parent;
    if (ast.isVariableDeclaration(declaration) && declaration.initializer === value && ast.isIdentifier(declaration.name)
      && (declaration.parent.flags & ast.NodeFlags.Const)) {
      references(declaration.name, use => loader(use, origin));
    } else loader(call, origin);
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

  const candidates: ts.Identifier[] = [];
  function visit(node: ts.Node): void {
    // 只核对源码中有声明的同名属性。命名空间取值和解构来源不明时只记待查。
    let owner: ts.Node | undefined = member(node, "createRequire");
    if (ast.isBindingElement(node)) {
      const key = node.propertyName ?? node.name;
      if (key && (ast.isIdentifier(key) || ast.isStringLiteral(key)) && key.text === "createRequire") owner = node.parent;
    }
    if (owner) {
      const type = checker.getTypeAtLocation(owner);
      if (!type || !checker.getPropertyOfType(type, "createRequire")?.declarations.length) unknown(factoryUnknown);
    }
    if (ast.isCallExpression(node)) {
      const target = ast.skipOuterExpressions(node.expression);
      if (target.kind === ast.SyntaxKind.ImportKeyword && literal(node) === undefined) unknown("无法确定动态 import 的目标");
      if (ast.isIdentifier(target) && target.text === "createRequire") candidates.push(target);
      const callee = ast.skipOuterExpressions(member(target, "resolve") ?? target);
      // Bun 已追踪字面量 require；require.resolve 需核对完整实参。
      if (ast.isIdentifier(callee) && callee.text === "require" && (target !== callee || literal(node) === undefined)) {
        candidates.push(callee);
      }
    }
    node.forEachChild(visit);
  }
  visit(source);
  // 批量核对全局调用，避免每次 require 都与编译器进程往返。局部加载器由上面的绑定负责。
  if (!candidates.length) return;
  const symbols = checker.getSymbolAtLocation(candidates);
  for (const [i, name] of candidates.entries()) {
    if (symbols[i]?.declarations.length) continue;
    if (name.text === "createRequire") unknown(factoryUnknown);
    else loader(name, "global");
  }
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
        else {
          inspect(ast, source, project.checker, evidence);
          evidence.checked();
        }
      } catch { evidence.unknown("无法分析加载表达式"); }
    }
  } catch {
    for (const file of names.values()) report(file).unknown("无法启动 TypeScript 加载分析，请检查工具依赖");
  } finally {
    api?.close();
  }
}
