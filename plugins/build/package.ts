import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { stringify } from "yaml";
import { checkDirectory, regularFile, relativeWithin } from "../../src/artifact-store.ts";
import { asJson, checkSchemas } from "../../src/bindings.ts";
import { bindingOptions, moduleParts, readDocument, text } from "../../src/config.ts";
import { checkRuntime, exactVersion, isPackageRef } from "../../src/install-release.ts";
import { readProjectDefinition, type ProjectDefinition } from "../../src/manifest.ts";
import { serviceEntries } from "../../src/service-entry.ts";
import { object, type Json } from "../../src/model.ts";
import { packageName } from "../../src/package-name.ts";
import { resolvePackage, resolvePackageProject, type PackageTables } from "../../src/package-project.ts";
import { runPnpm } from "../../src/pnpm.ts";
import { listProject } from "../../src/project.ts";
import { rejectRelations } from "../../src/relations.ts";
import { expandRequest } from "../../src/request.ts";
import { commandTarget } from "../../src/structured.ts";
import { isInlineCommand } from "../cli/tree.ts";
import { readSettingsDeclaration } from "../declarations/settings.ts";
import { checkLoads, compile } from "./compile.ts";
import { compositionBindings, requestBindings } from "./composition.ts";
import { declarationOptions } from "./declaration.ts";
import { stageResources } from "./resources.ts";

// 只解开刚由 pnpm 选出的文件。校验、转换和生成都在临时副本中完成。
async function tar(cwd: string, args: string[]) {
  try {
    await promisify(execFile)("tar", args, { cwd, windowsHide: true });
  } catch (cause) {
    throw new Error("插件包处理失败，请检查 tar 和 pnpm 生成的压缩包", { cause });
  }
}

// 只回填发现层已确认的本地调用目标。帮助、示例和选项即使写着同一路径也保持原义。
function rewriteCommands(value: Json, paths: Map<string, string>, table = true): Json {
  if (typeof value === "string") return paths.get(normalize(value)) ?? value;
  if (Array.isArray(value)) return value.map(part => rewriteCommands(part, paths, table));
  if (object(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (table || key === "commands" || key === "call" || key === "module" || isInlineCommand(key)) {
        value[key] = rewriteCommands(child, paths, key === "commands" || key === "$merge");
      }
    }
  }
  return value;
}

export async function packPlugin(project: ProjectDefinition, args: string[]) {
  if (args.length > 1 || args[0] === "" || args[0]?.startsWith("-")) throw new Error("用法：pack [输出目录或 .tgz 文件]");
  const base = dirname(project.file);
  checkRuntime(project.doc.runtime, project.file);
  const manifest = join(base, "package.json");
  const pkg = await readDocument(manifest);
  if (!object(pkg) || !exactVersion(pkg.version)) throw new Error(manifest + "：需要包名和精确版本");
  const name = packageName(pkg.name, manifest + " name");
  if (object(pkg.publishConfig) && pkg.publishConfig.directory !== undefined) {
    throw new Error(manifest + "：请在 publishConfig.directory 指定的交付项目内打包");
  }
  const out = args[0] ? resolve(args[0]) : join(base, "dist");
  const file = out.endsWith(".tgz") ? out : join(out, name.replace(/^@/, "").replace("/", "-") + "-" + pkg.version + ".tgz");
  const dir = dirname(file);
  await checkDirectory(dir, relativeWithin(base, dir) === undefined ? dir : base);
  if (await regularFile(file)) throw new Error(file + "：插件包已存在，请更换输出位置");

  await using temp = await mkdtempDisposable(join(tmpdir(), "jr-pack-"));
  const stage = temp.path;
  const root = join(stage, "package");
  const archive = join(stage, "plugin.tgz");
  await runPnpm(base, ["pack", "--out", archive]);
  await tar(stage, ["-xzf", "plugin.tgz"]);
  const packed = await readDocument(join(root, "package.json"));
  if (!object(packed) || packed.name !== name || packed.version !== pkg.version) throw new Error(manifest + "：打包后名称或版本不一致");
  const dependencies = [packed.dependencies, packed.optionalDependencies];

  function dependency(spec: string) {
    const id = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
    if (!dependencies.some(group =>
      object(group) && Object.hasOwn(group, id) && typeof group[id] === "string" && group[id].trim())) {
      throw new Error(manifest + "：请在 dependencies 中声明运行依赖 " + id);
    }
    return id;
  }

  async function included(from: string, path: string) {
    const source = resolve(from, path);
    if (isAbsolute(path) || !relativeWithin(root, source)) throw new Error(path + "：需要包内相对路径");
    await checkDirectory(dirname(source), root);
    if (!await regularFile(source)) throw new Error(name + "：插件包缺少 " + relative(root, source) + "，请检查 package.json 的 files 和忽略规则");
    return source;
  }

  let changed = false;
  const modules = new Map<string, { path: string; exports: string[] }>();
  const inputs = new Map<string, boolean>();
  const packages = new Set<string>();
  const tables: PackageTables = new Map();
  async function prepareModule(source: string) {
    const known = modules.get(source);
    if (known) return known;
    const original = join(base, relative(root, source));
    const target = join(stage, modules.size + ".mjs");
    const info = await compile(root, source, target, original, "package");
    for (const path of info.inputs) {
      const file = await included(root, path);
      // 多个入口共享实现时，只要有一个入口需要跨目录合并，就按迁移检查。
      inputs.set(file, inputs.get(file) || (info.convert && dirname(file) !== dirname(source)));
    }
    for (const spec of info.external) packages.add(dependency(spec));
    // 保留可直接加载的 JS 原件。转换产物与原入口同目录，保持资源定位不变。
    let path = source;
    if (info.convert) {
      path = source + ".mjs";
      await copyFile(target, path, constants.COPYFILE_EXCL);
    }
    const result = { path, exports: info.exports };
    modules.set(source, result);
    return result;
  }

  const seen = new Set<string>();
  async function prepare(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    const definition = await readProjectDefinition(file);
    const { doc, refs, plugins, actions, cli, limits } = definition;
    serviceEntries(doc, file);
    const folder = dirname(file);
    const author = join(base, relative(root, file));
    // 只在检查时把包引用定位到作者安装的直接依赖，不将绝对路径写回交付声明。
    for (const [alias, ref] of Object.entries(refs)) {
      if (isPackageRef(ref)) refs[alias] = (await resolvePackageProject(author, dependency(ref.package), tables)).file;
      else if (typeof ref === "string") await prepare(await included(folder, ref));
      else throw new Error(author + " plugins." + alias + "：插件包需要包内清单或 package 依赖");
    }
    let rewrite = false;
    if (doc.resources !== undefined) {
      const owner = author === project.file ? project : await readProjectDefinition(author);
      const work = join(stage, "prepare-" + seen.size);
      const resources = await stageResources(owner, folder, work, ["package.json", "node_modules"], dir);
      const paths = Object.keys(resources ?? {});
      for (const key of paths) {
        const path = join(folder, key);
        const data = await readFile(join(work, "resources", key));
        if (await regularFile(path)) {
          if (!(await readFile(path)).equals(data)) throw new Error(key + "：生成资源与包内文件冲突");
        } else {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, data, { flag: "wx" });
          changed = true;
        }
      }
      // 映射和生成动作只在作者端解释。普通路径表无需重写清单。
      if (!Array.isArray(doc.resources)) {
        doc.resources = paths;
        rewrite = true;
      }
    }
    // 必须从 pnpm 选出的副本读取，避免只在作者目录中存在的 Schema 随包丢失。
    if (definition.settings) readSettingsDeclaration(definition.settings);
    for (const table of [plugins, actions]) {
      for (const [key, value] of Object.entries(table)) {
        if (table === plugins && refs[key]) continue;
        const at = author + " " + key;
        if (object(value) && "declaration" in value) {
          table[key] = asJson(declarationOptions(dirname(author), value, at), at);
          rewrite = true;
        }
        const spec = table[key];
        if (object(spec)) checkSchemas(await bindingOptions(spec, folder, at, limits), at);
      }
    }
    const bindings = await compositionBindings(definition);
    async function module(spec: string, action: boolean) {
      const { path, member } = moduleParts(spec, author);
      const source = await included(folder, path);
      if (!member && /\.ya?ml$/i.test(path)) {
        const { tasks, schedule } = expandRequest(await readDocument(source), bindings);
        rejectRelations(schedule, path + " 组合内部");
        for (const task of tasks) requestBindings(bindings, task, path);
        return spec;
      }
      if (!/\.[cm]?[jt]s$/i.test(path)) throw new Error(spec + "：插件包需要 JS/TS 模块或 YAML 请求");
      const info = await prepareModule(source);
      if (!action && member) throw new Error(spec + "：命令模块不能指定导出");
      if (action && !info.exports.includes(member ?? "default")) throw new Error(spec + "：缺少导出 " + (member ?? "default"));
      if (info.path === source) return spec;
      rewrite = true;
      return "./" + relative(folder, info.path).split(sep).join("/") + (member ? "#" + member : "");
    }
    for (const table of [plugins, actions]) {
      for (const [key, spec] of Object.entries(table)) {
        if (table === plugins && refs[key]) continue;
        if (object(spec)) spec.module = await module(text(spec.module, author + " " + key), true);
        else table[key] = await module(text(spec, author + " " + key), true);
      }
    }
    const entries = await listProject(definition);
    if (!entries.length) throw new Error(author + "：没有可交付的公开入口");
    if (definition.defaultCli && !entries.some(item => item.kind === "cli" && item.name === definition.defaultCli && item.tree)) {
      throw new Error(author + " defaultCli：需要已导出的命令树 " + definition.defaultCli);
    }
    const paths = new Map<string, string>();
    for (const entry of entries) {
      if (entry.kind !== "cli") continue;
      if (!entry.tree) {
        const path = relative(folder, entry.entry);
        const next = await module(path, false);
        if (next !== path) paths.set(normalize(path), next);
        continue;
      }
      for (const { manifest, target } of entry.targets.values()) {
        // 挂载只改公开名称，模块仍由声明它的项目交付。
        if (manifest !== file) continue;
        const ref = commandTarget(target, author);
        if (ref.kind === "action") {
          if (!bindings.has(ref.action)) throw new Error(author + "：命令缺少绑定 " + target);
        } else {
          const next = await module(target, true);
          if (next !== target) paths.set(normalize(target), next);
        }
      }
    }
    if (paths.size) rewriteCommands(cli, paths);
    if (rewrite) {
      await writeFile(file, stringify(doc));
      changed = true;
    }
  }
  await prepare(await included(root, "jr.yaml"));
  for (const [file, moved] of inputs) await checkLoads(file, moved);
  for (const id of packages) await resolvePackage(project.file, id, tables);
  // 无需变换时直接交付 pnpm 原件；否则只重新封装已经核过的文件集合。
  if (changed) await tar(stage, ["-czf", "plugin.tgz", "package"]);
  await mkdir(dir, { recursive: true });
  await copyFile(archive, file, constants.COPYFILE_EXCL);
  return { name, version: pkg.version, file };
}
