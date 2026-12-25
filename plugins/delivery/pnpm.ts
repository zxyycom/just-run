import { hash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { devNull } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, stringify } from "yaml";
import { checkDirectory, relativeWithin } from "../../src/artifact-store.ts";
import { readDocument } from "../../src/config.ts";
import { exactVersion } from "../../src/install-release.ts";
import { absent } from "../../src/install-sources.ts";
import { object } from "../../src/model.ts";
import { packageName } from "../../src/package-name.ts";
import { resolvePackage, type PackageTables } from "../../src/package-project.ts";
import { pnpm } from "../../src/pnpm.ts";
import { bundledDigest, readPackedManifest } from "../../src/pnpm-bundled.ts";
import { pnpmVersion } from "../../src/pnpm-state.ts";
import { deliveryPath } from "./archive.ts";

const productionGroups = ["dependencies", "optionalDependencies"] as const;
const dependencyGroups = [...productionGroups, "devDependencies"] as const;
const installedGroups = [...productionGroups, "peerDependencies"] as const;
const ignoredOptionalKey = "ignoredOptionalDependencies";
type Tarball = { name: string; spec: string; version?: string };
type NodeInstall = { pkg: Record<string, unknown>; workspace: boolean; ignored: ReadonlySet<string> };

async function sourceFile(root: string, file: string) {
  await checkDirectory(dirname(file), root);
  if (!(await lstat(file)).isFile()) throw new Error(file + "：需要普通文件，不能使用符号链接");
}

function installScripts(pkg: Record<string, unknown>) {
  const scripts = pkg.scripts;
  return object(scripts) && ["preinstall", "install", "postinstall", "pnpm:devPreinstall"].some(k => Object.hasOwn(scripts, k));
}

function ignoredOptionalNames(value: unknown, at: string) {
  if (value === undefined) return [];
  const field = at + " " + ignoredOptionalKey;
  if (!Array.isArray(value)) throw new Error(field + "：需要包名数组");
  return value.map((name: unknown) => packageName(name, field));
}

function omitsOptional(pkg: Record<string, unknown>, group: string, name: string, ignored: ReadonlySet<string>) {
  // pnpm 以 optionalDependencies 为准，也移除 dependencies 中被同名可选声明覆盖的项。
  return ignored.has(name) && (group === "optionalDependencies"
    || group === "dependencies" && object(pkg.optionalDependencies) && Object.hasOwn(pkg.optionalDependencies, name));
}

// tgz 必须来自明确登记的源。写入的是核对过摘要的同一份字节，而不是再复制一次源路径。
async function copyLockedTarballs(project: string, target: string, entries: Map<string, Tarball>,
  packages: Record<string, unknown>, missingAllowed: ReadonlySet<string> = new Set()) {
  const copied = new Map<string, { integrity: string; name: unknown; version: unknown }>();
  for (const [id, pin] of Object.entries(packages)) {
    if (!object(pin) || !object(pin.resolution) || pin.resolution.type !== undefined || typeof pin.resolution.integrity !== "string") {
      throw new Error("pnpm-lock.yaml：只支持带完整性摘要的压缩包");
    }
    const entry = entries.get(id);
    if (!entry) {
      const { tarball } = pin.resolution;
      const lockedVersion = id.slice(id.indexOf("@", 1) + 1);
      if (!exactVersion(lockedVersion) || tarball !== undefined && (typeof tarball !== "string" || !/^https:\/\/[^/@?#]+\/[^?#]+$/.test(tarball))) {
        throw new Error("pnpm-lock.yaml：只支持普通版本锁及项目直接声明的本地或随版包");
      }
      continue;
    }
    const { name, spec, version } = entry;
    const path = spec.slice("file:".length);
    if (!exactVersion(pin.version) || (version !== undefined && version !== pin.version) || pin.resolution.tarball !== spec) {
      throw new Error(name + "：本地 tarball 位置或版本与锁不符");
    }
    let data = copied.get(path);
    if (!data) {
      const source = join(project, path);
      if (missingAllowed.has(id) && !await lstat(source).catch(absent)) continue;
      await sourceFile(project, source);
      const bytes = await readFile(source);
      const integrity = "sha512-" + hash("sha512", bytes, "base64");
      const bundled = bundledDigest(path);
      if (bundled && hash("sha256", bytes) !== bundled) throw new Error(path + "：随版包摘要不符");
      if (pin.resolution.integrity !== integrity) throw new Error(path + "：本地 tarball 完整性与锁不符");
      const dest = join(target, path);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, bytes, { flag: "wx" });
      // 包身份来自已校验的原件，不依赖 pnpm 可能截短或哈希的虚拟仓目录名。
      const pkg = await readPackedManifest(dest);
      if (!object(pkg)) throw new Error(path + "：package/package.json 需要对象");
      data = { integrity, name: pkg.name, version: pkg.version };
      copied.set(path, data);
    }
    if (pin.resolution.integrity !== data.integrity) throw new Error(path + "：本地 tarball 完整性与锁不符");
    if (data.name !== name || data.version !== pin.version) throw new Error(path + "：本地包实际身份与锁定版本不符");
  }
  return copied.keys();
}

function checkLockReferences(lock: Record<string, unknown>, importer: Record<string, unknown>, packages: Record<string, unknown>,
  tarballs: Map<string, Tarball>, ignored: ReadonlySet<string>) {
  const snapshots = lock.snapshots ?? {};
  if (!object(snapshots)) throw new Error("pnpm-lock.yaml snapshots：需要对象");
  for (const [table, imported] of [[importer, true], ...Object.values(snapshots).map(snapshot => [snapshot, false] as const)] as const) {
    if (!object(table)) throw new Error("pnpm-lock.yaml：依赖表无效");
    for (const group of dependencyGroups) {
      if (table[group] === undefined) continue;
      const deps = table[group];
      if (!object(deps)) throw new Error("pnpm-lock.yaml " + group + "：需要对象");
      for (const [name, entry] of Object.entries(deps)) {
        if (group === "optionalDependencies" && ignored.has(name)) {
          throw new Error("pnpm-lock.yaml " + group + "：仍锁定了已忽略的 " + name + "，请在消费项目重新生成锁");
        }
        const version = imported && object(entry) ? entry.version : entry;
        if (typeof version !== "string" || /^[./\\]/.test(version) || /(?:^|[(@])(?:link|workspace|portal|https?|git|github):/i.test(version)) {
          throw new Error("pnpm-lock.yaml " + name + "：锁不能引用外部链接、目录或非包版本");
        }
        if (version.startsWith("file:")) {
          const id = name + "@" + version.split("(")[0];
          if (!tarballs.has(id)) throw new Error("pnpm-lock.yaml " + name + "：锁引用未声明的本地包");
          if (!Object.hasOwn(packages, id)) throw new Error("pnpm-lock.yaml " + name + "：缺少引用的本地包锁条目");
        }
      }
    }
  }
}

function tarballPath(project: string, spec: string, at: string) {
  const raw = spec.slice("file:".length);
  const native = process.platform === "win32" ? raw.replaceAll("\\", "/") : raw;
  const relativePath = relativeWithin(project, resolve(project, native));
  const path = relativePath && relativePath.split(sep).join("/");
  if (!/\.tgz$/i.test(native) || native.split("/").includes("..") || !path
    || !deliveryPath("project/" + path) || /[#%]/.test(path)
    || path.split("/").some(part => part.startsWith(".") || /^node_modules$/i.test(part))
    || /^(?:data|settings|cache)\//i.test(path) || /(?:^|[._/-])(?:secret|credential|token)(?:[._/-]|$)/i.test(path)) {
    throw new Error(at + "：file: 需要项目内普通 .tgz，且不能指向现场目录");
  }
  return path;
}

type DevSelection = { omit: ReadonlySet<string>; include: ReadonlySet<string>; work: string };

export async function prepareNode(project: string, target: string, selection?: DevSelection) {
  if (!selection || !selection.omit.size && !selection.include.size) return prepareNodeFiles(project, target);
  const scratch = join(selection.work, "node-delivery");
  await mkdir(scratch);
  // 先用既有规则校验源锁、来源和本地包；只对独占副本调用 pnpm。
  const prepared = await prepareNodeFiles(project, scratch, selection.omit);
  const pkg = prepared.pkg;
  const before: unknown = parse(await readFile(join(scratch, "pnpm-lock.yaml"), "utf8"));
  const dev = pkg.devDependencies;
  if (!object(dev)) return prepareNodeFiles(scratch, target);
  let changed = false;
  for (const name of selection.omit) {
    if (Object.hasOwn(dev, name)) { delete dev[name]; changed = true; }
  }
  for (const name of selection.include) {
    if (!Object.hasOwn(dev, name)) continue;
    if (!productionGroups.some(group => object(pkg[group]) && Object.hasOwn(pkg[group], name))) {
      if (pkg.dependencies === undefined) pkg.dependencies = {};
      if (!object(pkg.dependencies)) throw new Error("package.json dependencies：需要对象");
      pkg.dependencies[name] = dev[name];
    }
    delete dev[name];
    changed = true;
  }
  if (changed) {
    await writeFile(join(scratch, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(env)) if (/^(?:pnpm|npm)_config_/i.test(key)) delete env[key];
    delete env.NODE_PATH;
    delete env.NODE_OPTIONS;
    Object.assign(env, {
      NPM_CONFIG_USERCONFIG: devNull, PNPM_CONFIG_USERCONFIG: devNull, XDG_CONFIG_HOME: selection.work,
      pnpm_config_store_dir: process.env.pnpm_config_store_dir ?? process.env.PNPM_CONFIG_STORE_DIR,
      pnpm_config_offline: "true",
    });
    const run = await pnpm(scratch, env, selection.work);
    await run(["install", "--offline", "--lockfile-only", "--no-frozen-lockfile", ...(prepared.workspace ? [] : ["--ignore-workspace"])]);
    const after: unknown = parse(await readFile(join(scratch, "pnpm-lock.yaml"), "utf8"));
    if (!object(before) || !object(after) || !object(before.importers) || !object(after.importers)
      || !object(before.importers["."]) || !object(after.importers["."])) throw new Error("pnpm-lock.yaml：交付锁无效");
    const oldImporter = before.importers["."], newImporter = after.importers["."];
    for (const group of dependencyGroups) {
      const oldGroup = object(oldImporter[group]) ? oldImporter[group] : {};
      const newGroup = object(newImporter[group]) ? newImporter[group] : {};
      for (const [name, pin] of Object.entries(oldGroup)) {
        if (group === "devDependencies" && (selection.omit.has(name) || selection.include.has(name))) continue;
        if (!isDeepStrictEqual(pin, newGroup[name])) throw new Error("pnpm-lock.yaml " + name + "：离线交付不能改变锁定版本");
      }
      for (const [name, pin] of Object.entries(newGroup)) {
        const previous = group === "dependencies" && selection.include.has(name) && !Object.hasOwn(oldGroup, name)
          && object(oldImporter.devDependencies) ? oldImporter.devDependencies[name] : oldGroup[name];
        if (!isDeepStrictEqual(pin, previous)) throw new Error("pnpm-lock.yaml " + name + "：离线交付不能改变锁定版本");
      }
    }
    for (const section of ["packages", "snapshots"]) {
      const oldTable = before[section] ?? {}, newTable = after[section] ?? {};
      if (!object(oldTable) || !object(newTable)) throw new Error("pnpm-lock.yaml " + section + "：需要对象");
      for (const [id, pin] of Object.entries(newTable)) {
        if (!isDeepStrictEqual(pin, oldTable[id])) throw new Error("pnpm-lock.yaml " + id + "：离线交付不能改变锁定依赖");
      }
    }
  }
  return prepareNodeFiles(scratch, target);
}

async function prepareNodeFiles(project: string, target: string, omittedDev: ReadonlySet<string> = new Set()) {
  const file = join(project, "package.json"), lockFile = join(project, "pnpm-lock.yaml");
  await sourceFile(project, file);
  await sourceFile(project, lockFile);
  const rawPackage = await readFile(file, "utf8"), rawLock = await readFile(lockFile, "utf8");
  const pkg: unknown = JSON.parse(rawPackage), lock: unknown = parse(rawLock);
  if (!object(pkg)) throw new Error("package.json：需要对象");
  if (installScripts(pkg)) throw new Error("package.json：部署不执行安装脚本，请先移除安装期依赖");
  if (pkg.workspaces !== undefined || !object(lock) || lock.lockfileVersion !== "9.0"
    || !object(lock.importers) || !object(lock.importers["."]) || Object.keys(lock.importers).length !== 1) {
    throw new Error("pnpm-lock.yaml：只支持独立项目的 9.0 锁，不支持工作区");
  }
  if (lock.patchedDependencies !== undefined) throw new Error("pnpm-lock.yaml：离线部署暂不支持补丁");
  const packages = lock.packages ?? {};
  if (!object(packages)) throw new Error("pnpm-lock.yaml packages：需要对象");
  const importer = lock.importers["."];
  const entries = new Map<string, Tarball>();
  const missingAllowed = new Set<string>();

  // 只允许随版覆盖和按精确包名省略可选依赖。
  const workspaceFile = join(project, "pnpm-workspace.yaml");
  let workspaceConfig: Record<string, unknown> | undefined;
  if (await lstat(workspaceFile).catch(absent)) {
    await sourceFile(project, workspaceFile);
    const value: unknown = parse(await readFile(workspaceFile, "utf8"));
    if (!object(value) || Object.keys(value).length === 0
      || Object.keys(value).some(k => k !== "overrides" && k !== ignoredOptionalKey)) {
      throw new Error("pnpm-workspace.yaml：只支持随版包的 overrides 和 " + ignoredOptionalKey + "，不支持其他工作区配置");
    }
    workspaceConfig = value;
  }
  const names = ignoredOptionalNames(workspaceConfig?.[ignoredOptionalKey], "pnpm-workspace.yaml").sort();
  const lockedNames = ignoredOptionalNames(lock[ignoredOptionalKey], "pnpm-lock.yaml").sort();
  if (names.length !== lockedNames.length || names.some((name, index) => name !== lockedNames[index])) {
    throw new Error("pnpm-lock.yaml：" + ignoredOptionalKey + " 与 pnpm-workspace.yaml 不符，请在消费项目重新生成锁");
  }
  const ignored = new Set(names);
  const overrides = workspaceConfig?.overrides;
  if (overrides !== undefined) {
    if (!object(overrides)) throw new Error("pnpm-workspace.yaml overrides：需要对象");
    const lockOverrides = lock.overrides;
    if (!object(lockOverrides) || Object.keys(lockOverrides).length !== Object.keys(overrides).length) {
      throw new Error("pnpm-lock.yaml：随版包覆盖与工作区配置不符");
    }
    for (const [selector, requested] of Object.entries(overrides)) {
      // 安装端将覆盖限制到请求它的父包。多个消费方可以共用同一份锁定制品。
      const prefix = selector.indexOf(">");
      if (prefix !== -1) {
        const parent = selector.slice(0, prefix);
        const versionAt = parent.lastIndexOf("@");
        if (versionAt > 0 && !exactVersion(parent.slice(versionAt + 1))) {
          throw new Error("pnpm-workspace.yaml：父包版本必须是精确版本");
        }
        packageName(versionAt > 0 ? parent.slice(0, versionAt) : parent, "pnpm-workspace.yaml overrides");
      }
      const dependency = selector.slice(prefix + 1);
      const at = dependency.lastIndexOf("@"), version = dependency.slice(at + 1);
      if (at <= 0 || !exactVersion(version)) throw new Error("pnpm-workspace.yaml：overrides 需要包名和精确版本");
      const name = packageName(dependency.slice(0, at), "pnpm-workspace.yaml overrides");
      const path = typeof requested === "string" && requested.startsWith("file:./") ? requested.slice("file:./".length) : undefined;
      if (!path || !bundledDigest(path)) throw new Error("pnpm-workspace.yaml：覆盖只能引用项目内 .jr-bundled/<sha256>.tgz");
      if (lockOverrides[selector] !== requested) throw new Error("pnpm-lock.yaml：随版包覆盖与工作区配置不符");
      const spec = "file:" + path;
      const id = name + "@" + spec;
      if (entries.has(id) && entries.get(id)?.version !== version) {
        throw new Error("pnpm-workspace.yaml：同一个随版包文件不能覆盖不同版本");
      }
      entries.set(id, { name, spec, version });
    }
  } else if (lock.overrides !== undefined) {
    throw new Error("pnpm-lock.yaml：缺少锁定覆盖所用的 pnpm-workspace.yaml overrides");
  }
  if (workspaceConfig) await writeFile(join(target, "pnpm-workspace.yaml"), stringify(workspaceConfig), { flag: "wx" });

  let packageRewritten = false, lockRewritten = false;
  for (const key of [...dependencyGroups, "peerDependencies"]) {
    const deps = pkg[key];
    if (deps === undefined) continue;
    if (!object(deps)) throw new Error("package.json " + key + "：需要对象");
    for (const [name, value] of Object.entries(deps)) {
      const at = "package.json " + key + "." + packageName(name, "package.json " + key);
      if (typeof value !== "string") throw new Error(at + "：依赖必须是字符串");
      if (!value.startsWith("file:") || key === "peerDependencies") {
        if (!/^(?:npm:(?:@[^/]+\/)?[\w.-]+@)?[\w.*~^<>=+| -]+$/.test(value)) {
          throw new Error(at + "：只支持普通包版本及项目内直接 tgz 依赖");
        }
        continue;
      }
      const path = tarballPath(project, value, at);
      const relativeSpec = isAbsolute(value.slice("file:".length)) ? "file:./" + path : undefined;
      if (relativeSpec) {
        deps[name] = relativeSpec;
        packageRewritten = true;
      }
      if (omitsOptional(pkg, key, name, ignored)) continue;
      const spec = "file:" + path;
      const group = importer[key], item = object(group) ? group[name] : undefined;
      if (!object(item) || item.specifier !== value || typeof item.version !== "string"
        || !(item.version === spec || item.version.startsWith(spec + "("))) {
        throw new Error(at + "：本地 tarball 声明、位置与锁不符");
      }
      entries.set(name + "@" + spec, { name, spec });
      if (key === "devDependencies" && omittedDev.has(name)
        && !productionGroups.some(group => object(pkg[group]) && Object.hasOwn(pkg[group], name))) {
        missingAllowed.add(name + "@" + spec);
      }
      if (relativeSpec) {
        // 锁的 package 与 snapshot 仍指向原相对位置，只同步改写 importer 的请求。
        item.specifier = relativeSpec;
        lockRewritten = true;
      }
    }
  }
  checkLockReferences(lock, importer, packages, entries, ignored);
  const tarballs = await copyLockedTarballs(project, target, entries, packages, missingAllowed);
  await writeFile(join(target, "package.json"), packageRewritten ? JSON.stringify(pkg, null, 2) + "\n" : rawPackage, { flag: "wx" });
  await writeFile(join(target, "pnpm-lock.yaml"), lockRewritten ? stringify(lock) : rawLock, { flag: "wx" });
  return { pkg, workspace: workspaceConfig !== undefined, tarballs, ignored };
}

// 安装在独占暂存区；不执行安装脚本、项目钩子或包管理器换版。
export async function installNode(root: string, config: string, { pkg, workspace, ignored }: NodeInstall) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:pnpm|npm)_config_/i.test(key)) delete env[key];
  }
  delete env.NODE_PATH;
  delete env.NODE_OPTIONS;
  Object.assign(env, {
    NPM_CONFIG_USERCONFIG: devNull, PNPM_CONFIG_USERCONFIG: devNull, XDG_CONFIG_HOME: config,
    pnpm_config_store_dir: process.env.pnpm_config_store_dir ?? process.env.PNPM_CONFIG_STORE_DIR,
    pnpm_config_offline: "true",
  });
  try {
    const run = await pnpm(root, env, config);
    await run(["install", "--offline", "--frozen-lockfile", "--prod",
      ...(workspace ? [] : ["--ignore-workspace"]), "--config.enable-global-virtual-store=false",
      "--config.node-linker=isolated", "--config.package-import-method=copy",
      "--config.prefer-symlinked-executables=true",
    ]);
  } catch (error) {
    const code = error instanceof Error ? error.message.match(/\b(?:ERR_PNPM_[A-Z0-9_]+|ENOENT|EACCES|EPERM)\b/)?.[0] : undefined;
    throw new Error("离线恢复项目 Node 依赖失败" + (code ? " (" + code + ")" : "")
      + "，请检查 pnpm " + pnpmVersion + "、锁和已有缓存");
  }
  const modulesRoot = join(root, "node_modules");
  const virtual = join(modulesRoot, ".pnpm");
  await checkDirectory(virtual, root);
  // 包管理器状态不是运行输入，可能记录打包机的存储与项目路径。
  for (const file of [".modules.yaml", ".package-map.json", ".pnpm-workspace-state-v1.json", ".pnpm/lock.yaml"]) {
    await rm(join(modulesRoot, file), { force: true });
  }
  // 包树和可执行链接都必须可移动，且不能借用暂存区之外的文件。
  async function check(dir: string) {
    for (const name of await readdir(dir)) {
      const path = join(dir, name), st = await lstat(path);
      if (st.isSymbolicLink()) {
        const link = await readlink(path);
        const actual = await realpath(path).catch(absent);
        if (isAbsolute(link) || !actual || !relativeWithin(modulesRoot, actual)) throw new Error(path + "：依赖链接缺失或越界");
      } else if (st.isDirectory()) await check(path);
      else if (!st.isFile()) throw new Error(path + "：不支持的依赖文件");
      else if (dir.endsWith(sep + ".bin")) {
        throw new Error(path + "：离线部署需要可移动的相对命令链接，不支持 pnpm shim");
      }
    }
  }
  if (await lstat(modulesRoot).catch(absent)) await check(modulesRoot);
  const tables: PackageTables = new Map();
  // 名单按包名匹配，省略事实属于声明该可选生产依赖的项目。
  const omitted = new Map<string, Set<string>>();
  async function checkInstalled(file: string, manifest: Record<string, unknown>, groups: typeof productionGroups | typeof installedGroups) {
    const skipped = new Set<string>();
    for (const group of groups) {
      const deps = manifest[group];
      if (deps === undefined) continue;
      if (!object(deps)) throw new Error(file + " " + group + "：依赖清单无效");
      const peerMeta = group === "peerDependencies" && object(manifest.peerDependenciesMeta) ? manifest.peerDependenciesMeta : undefined;
      for (const name of Object.keys(deps)) {
        const meta = peerMeta?.[name];
        if (omitsOptional(manifest, group, name, ignored)) {
          if (group === "optionalDependencies") skipped.add(name);
          continue;
        }
        if (object(meta) && meta.optional === true) continue;
        await resolvePackage(file, name, tables);
      }
    }
    if (skipped.size) omitted.set(await realpath(dirname(file)), skipped);
  }
  await checkInstalled(join(root, "package.json"), pkg, productionGroups);
  for (const folder of await readdir(virtual).catch(absent) ?? []) {
    const modules = join(virtual, folder, "node_modules");
    const names = await readdir(modules).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT" || e.code === "ENOTDIR") return []; throw e; });
    for (const name of names) {
      const scope = join(modules, name);
      const children = name.startsWith("@") ? (await lstat(scope)).isDirectory() ? await readdir(scope) : [] : [""];
      for (const child of children) {
        const dir = child ? join(scope, child) : scope;
        if (!(await lstat(dir)).isDirectory()) continue;
        const file = join(dir, "package.json");
        const data = await readDocument(file);
        if (!object(data)) throw new Error(file + "：无效的包清单");
        if (installScripts(data)) {
          throw new Error(file + "：依赖需要安装脚本，离线部署不支持");
        }
        const binding = await lstat(join(dir, "binding.gyp")).catch(absent);
        if (binding) throw new Error(file + "：依赖需要本机构建，离线部署不支持");
        await checkInstalled(file, data, installedGroups);
      }
    }
  }
  return { tables, omitted };
}
