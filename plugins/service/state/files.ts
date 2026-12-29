import { hash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { isBuiltin, stripTypeScriptTypes } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { absent, checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { readDocument, readJson } from "@just-run/dsl/document";
import type { ActionSource } from "@just-run/declarations/manifest";
import { isStringArray, object } from "@just-run/contracts/values";
import { packageName } from "@just-run/sources/package-name";
import { resolvePackage, type PackageTables } from "@just-run/sources/packages";

// 入口不能靠 URL 查询参数隔离：子模块仍复用原路径，延迟读取的文件也会跟着变化。
// 只复制当前动作的导入及声明资源，不能把同目录的宿主状态、其他动作或开发文件算进来。
async function imports(file: string, code: string) {
  const { createScanner, SyntaxKind: K } = await import("typescript/unstable/ast");
  if (/\.[cm]?ts$/i.test(file)) code = stripTypeScriptTypes(code);
  const scanner = createScanner(true, undefined, code);
  // 同一模块里的重复引用只解析一次；require 可补后缀，不能和 import 合并。
  const paths = new Map<string, { path: string; commonJS: boolean }>();
  function add(path: string, commonJS: boolean) {
    paths.set((commonJS ? "require:" : "import:") + path, { path, commonJS });
  }
  const braces: ("block" | "template")[] = [];
  const beforeRegex = new Set([K.EqualsToken, K.OpenParenToken, K.OpenBracketToken, K.CommaToken,
    K.AmpersandAmpersandToken, K.BarBarToken, K.ExclamationToken, K.QuestionToken, K.SemicolonToken,
    K.ReturnKeyword, K.ColonToken, K.EqualsGreaterThanToken, K.EndOfFile, K.TemplateHead, K.TemplateMiddle,
    K.OpenBraceToken, K.ThrowKeyword, K.ElseKeyword, K.QuestionQuestionToken, K.CaseKeyword]);
  const control = new Set([K.IfKeyword, K.WhileKeyword, K.ForKeyword, K.WithKeyword]);
  const parentheses: boolean[] = [];
  let statement = false;
  let previous = K.EndOfFile;
  for (;;) {
    const start = scanner.getTokenEnd();
    let kind = scanner.scan();
    if (kind === K.EndOfFile && !braces.length && !parentheses.length && !scanner.isUnterminated()) return paths.values();
    if ((kind === K.SlashToken || kind === K.SlashEqualsToken) && (statement || beforeRegex.has(previous))) {
      kind = scanner.reScanSlashToken();
    }
    if (kind === K.OpenParenToken) parentheses.push(control.has(previous));
    statement = kind === K.CloseParenToken && parentheses.pop() === true;
    // 模板头和中段已包含 ${ 的左括号；只有配对的右括号才恢复模板扫描。
    if (kind === K.CloseBraceToken && braces.pop() === "template") kind = scanner.reScanTemplateToken(false);
    if (kind === K.OpenBraceToken) braces.push("block");
    if (kind === K.TemplateHead || kind === K.TemplateMiddle) braces.push("template");
    if (kind === K.EndOfFile || kind === K.Unknown || scanner.isUnterminated() || scanner.getTokenEnd() <= start) {
      throw new Error(file + "：无法静态分析托管依赖，位置 " + start);
    }
    if (kind === K.StringLiteral && (previous === K.FromKeyword || previous === K.ImportKeyword)) {
      add(scanner.getTokenValue(), false);
    }
    if ((kind === K.ImportKeyword || kind === K.RequireKeyword) && previous !== K.DotToken) {
      scanner.lookAhead(() => {
        if (scanner.scan() !== K.OpenParenToken) return;
        const arg = scanner.scan();
        const path = scanner.getTokenValue();
        const end = scanner.scan();
        if ((arg !== K.StringLiteral && arg !== K.NoSubstitutionTemplateLiteral)
          || (end !== K.CloseParenToken && end !== K.CommaToken)) {
          throw new Error(file + "：托管导入需要字面量模块路径");
        }
        add(path, kind === K.RequireKeyword);
      });
    }
    previous = kind;
  }
}

export function hostedFiles(stage: string) {
  const files = new Map<string, string>();
  const entries: { path: string; sha256: string; mode: number }[] = [];
  const junctions: { path: string; target: string }[] = [];
  const sources = new Map<string, { root: string; file: string }>();
  const roots = new Map<string, string>();
  const packages = new Set<string>();
  const modules = new Set<string>();
  const links = new Map<string, string>();

  function directory(root: string) {
    if (!roots.has(root)) roots.set(root, join(stage, String(roots.size)));
    return roots.get(root)!;
  }

  async function local(root: string, path: string) {
    const name = relativeWithin(root, path);
    if (!name || /[:\0]/.test(name) || name.toLowerCase().split(sep).includes("node_modules")) {
      throw new Error(path + "：模块和资源须在所属项目内");
    }
    await checkDirectory(dirname(path), root);
    return name;
  }

  async function copy(root: string, path: string, tree = false) {
    const name = await local(root, path);
    const target = join(directory(root), name);
    const key = JSON.stringify([root, name]);
    if (files.has(key)) return target;
    const info = await lstat(path);
    if (tree && info.isDirectory()) {
      await copyDirectory(root, path);
    } else {
      if (!info.isFile()) throw new Error(path + "：托管需要普通文件");
      const data = await readFile(path);
      await mkdir(dirname(target), { recursive: true });
      const mode = info.mode & 0o777;
      const sha256 = hash("sha256", data);
      await writeFile(target, data, { flag: "wx", mode });
      files.set(key, sha256);
      entries.push({ path: relative(stage, target), sha256, mode });
      if (/\.[cm]?[jt]s$/i.test(name)) sources.set(key, { root, file: path });
    }
    return target;
  }

  async function copyDirectory(root: string, dir: string) {
    for (const child of (await readdir(dir)).sort()) {
      if (/^(?:node_modules|\.git|\.local|\.env(?:\..*)?|\.npmrc|credentials\.json)$/i.test(child)) continue;
      await copy(root, join(dir, child), true);
    }
  }

  // 真实包根各自只保留一份，按 pnpm 的直接边在副本间连接，绝不链接回安装目录。
  async function dependency(root: string, name: string, tables: PackageTables, optional = false) {
    const key = join(root, "node_modules", name);
    if (links.has(key)) return;
    // 只跳过两个直接安装位置都空缺的可选边。残链、错包和缺少下级依赖仍交给正常校验。
    if (optional) {
      packageName(name, root);
      const parent = dirname(root);
      const modules = basename(parent).startsWith("@") ? dirname(parent) : parent;
      if (!await lstat(key).catch(absent)
        && (basename(modules) !== "node_modules" || !await lstat(join(modules, name)).catch(absent))) return;
    }
    const { root: actual } = await resolvePackage(join(root, "package.json"), name, tables);
    links.set(key, actual);
    if (!packages.has(actual)) {
      packages.add(actual);
      await copyDirectory(actual, actual);
      const pkg = await readJson(join(directory(actual), "package.json"));
      if (!object(pkg)) throw new Error(name + "：需要包清单");
      const { dependencies, peerDependencies, peerDependenciesMeta, optionalDependencies } = pkg;
      for (const group of [dependencies, peerDependencies, optionalDependencies]) {
        if (!object(group)) continue;
        for (const child of Object.keys(group)) {
          const meta = object(peerDependenciesMeta) && peerDependenciesMeta[child];
          const optional = group === peerDependencies
            ? object(meta) && meta.optional === true
            : object(optionalDependencies) && Object.hasOwn(optionalDependencies, child);
          await dependency(actual, child, tables, optional);
        }
      }
    }
    const link = join(directory(root), "node_modules", name);
    await mkdir(dirname(link), { recursive: true });
    await symlink(directory(actual), link, "junction");
    junctions.push({ path: relative(stage, link), target: relative(stage, directory(actual)) });
  }

  async function packageFile(root: string, dir: string) {
    const file = join(dir, "package.json");
    await local(root, file);
    if (await regularFile(file)) return copy(root, file);
  }

  // require.resolve 会跨重载缓存源路径的选择。每次按 Node 的文件、目录 main、index 顺序
  // 在项目内重新查找；目录入口的清单也必须随代码冻结。
  async function requirePath(root: string, file: string, path: string) {
    const extensions = [".js", ".json", ".node"];
    async function find(base: string, suffixes = ["", ...extensions]) {
      if (base === root) return;
      await local(root, base);
      for (const ext of suffixes) {
        const candidate = base + ext;
        const info = await lstat(candidate).catch(absent);
        if (info?.isSymbolicLink()) throw new Error(candidate + "：托管模块不能是链接");
        if (info?.isFile()) return realpath(candidate);
      }
    }
    const index = (dir: string) => find(join(dir, "index"), extensions);
    const base = resolve(dirname(file), path);
    if (!/(?:^|\/)\.{0,2}$/.test(path)) {
      const match = await find(base);
      if (match) return match;
    }
    const manifest = await packageFile(root, base);
    if (manifest) {
      const pkg = await readJson(manifest);
      if (object(pkg) && typeof pkg.main === "string" && pkg.main) {
        if (isAbsolute(pkg.main)) throw new Error(manifest + "：main 需要项目内相对路径");
        const main = resolve(base, pkg.main);
        const match = await find(main) ?? await index(main);
        if (match) return match;
      }
    }
    const match = await index(base);
    if (!match) throw new Error(file + "：找不到相对依赖 " + path);
    return match;
  }

  async function module(root: string, file: string, tables: PackageTables) {
    const target = await copy(root, file);
    if (modules.has(file) || /\.(json|node)$/.test(file)) return target;
    modules.add(file);
    // 子目录可以通过最近的 package.json 改变 .js 的模块类型。
    for (let dir = dirname(file); relativeWithin(root, dir); dir = dirname(dir)) {
      if (await packageFile(root, dir)) break;
    }
    for (const { path, commonJS } of await imports(file, await readFile(target, "utf8"))) {
      if (isBuiltin(path)) continue;
      if (commonJS ? /^\.{1,2}(?:[\\/]|$)/.test(path) : /^\.{1,2}\//.test(path)) {
        const child = commonJS ? await requirePath(root, file, path) : fileURLToPath(new URL(path, pathToFileURL(file)));
        await module(root, child, tables);
      } else {
        const id = path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/");
        await dependency(root, id, tables);
      }
    }
    return target;
  }

  return {
    async stage(owner: ActionSource, path: string) {
      if (isAbsolute(path)) throw new Error(owner.file + "：模块需要项目内相对路径");
      const root = await realpath(dirname(owner.file));
      await packageFile(root, root);
      const resources = owner.doc.resources;
      if (resources !== undefined) {
        if (!isStringArray(resources)) throw new Error(owner.file + "：托管需要已交付的资源路径数组，请先打包生成资源");
        for (const item of resources) await copy(root, resolve(root, item), true);
      }
      // 只在这次导入图遍历中复用直接依赖表，不让暂存结果长期持有包声明。
      return module(root, resolve(root, path), new Map());
    },
    async request(owner: ActionSource, path: string) {
      if (isAbsolute(path)) throw new Error(owner.file + "：组合需要项目内相对路径");
      const root = await realpath(dirname(owner.file));
      return readDocument(await copy(root, resolve(root, path)));
    },
    identity: () => ({ files: Object.fromEntries(files), links: Object.fromEntries(links) }),
    // 只保存副本内的相对布局，不能把指回暂存目录的绝对 junction 直接归档。
    layout: () => ({ entries, junctions }),
    // 开发重载只放开所选项目已有源码的内容变化，依赖、资源和文件集合仍须核对。
    development(root: string) {
      const watch: string[] = [];
      const fixed = new Map(files);
      for (const [key, source] of sources) {
        if (source.root !== root) continue;
        watch.push(source.file);
        fixed.delete(key);
      }
      return { watch, fixed: Object.fromEntries(fixed), links: Object.fromEntries(links) };
    },
  };
}
