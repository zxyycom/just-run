import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, mkdir, mkdtempDisposable, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { object } from "@just-run/contracts/values";
import { absent, checkDirectory } from "@just-run/paths";
import { pnpm, readPackedManifestBytes } from "@just-run/pnpm";
import { createRequirements } from "@just-run/pnpm/requirements";
import { satisfies, validRange } from "semver";
import { parseDocument } from "yaml";
import type { Host } from "./model.ts";
import {
  candidate, consumerManifest, hostId, hostPackage, installation, sourceName, staticDigest, verifyArchive, verifyHost, workspace,
} from "./verify.ts";

type Options = { archive: string; integrity: string; source?: string; store?: string; cache?: string };
const execute = promisify(execFile);

function environment(scratch: string): NodeJS.ProcessEnv {
  const at = (name: string) => join(scratch, name);
  const system = process.platform === "win32" ? join(process.env.SystemRoot!, "System32") : "/usr/bin:/bin";
  return {
    PATH: [dirname(process.execPath), system].join(delimiter), SystemRoot: process.env.SystemRoot,
    HOME: at("user"), USERPROFILE: at("user"), JR_HOME: at("jr"), PNPM_HOME: at("pnpm"),
    APPDATA: at("roaming"), LOCALAPPDATA: at("local"), XDG_CONFIG_HOME: at("config"),
    XDG_CACHE_HOME: at("cache"), XDG_DATA_HOME: at("data"), TMPDIR: scratch, TMP: scratch, TEMP: scratch,
  };
}

async function packedFile(archive: string, path: string, env: NodeJS.ProcessEnv) {
  const tar = process.platform === "win32" ? join(process.env.SystemRoot!, "System32/tar.exe") : "/usr/bin/tar";
  try {
    const { stdout } = await execute(tar, ["-xOzf", archive, "package/" + path], {
      env, cwd: dirname(archive), timeout: 15_000, windowsHide: true, encoding: "buffer", maxBuffer: 4 * 1024 * 1024,
    });
    if (stdout.length) return stdout;
  } catch { /* 不转发外部程序的输出。 */ }
  throw new Error(archive + "：无法读取 " + path + "，请核对原包和系统 tar");
}

async function inspect(archive: string, env: NodeJS.ProcessEnv) {
  const pkg = await readPackedManifestBytes(archive);
  const { version, pkg: data } = hostPackage(pkg);
  // 离线安装不能经 git、目录链接或包内的本机路径引入另一份代码。
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    const deps = data[field];
    if (deps !== undefined && (!object(deps) || Object.values(deps).some(v => typeof v !== "string" || !v.trim() || !validRange(v)))) {
      throw new Error("原包 package.json " + field + "：仅支持离线仓中可解析的 SemVer 依赖");
    }
  }
  const manifest = await packedFile(archive, "jr.yaml", env);
  const doc = parseDocument(manifest.toString("utf8"), { logLevel: "error" });
  const host: unknown = !doc.errors.length && !doc.warnings.length && doc.toJS({ maxAliasCount: 0 });
  if (!object(host) || host.name !== "just-run" || host.version !== version) {
    throw new Error("jr.yaml：宿主名称或版本与原包不一致");
  }
  for (const bin of ["jr", "global-jr"]) {
    const runtime = object(host.buildRuntime) && host.buildRuntime[bin];
    const options = object(runtime) && runtime.options;
    if (!object(options) || typeof options.node !== "string" || !options.node.trim()
      || !satisfies(process.versions.node, options.node) || options.environment !== (bin === "jr" ? "nearest" : "global")) {
      throw new Error("jr.yaml buildRuntime." + bin + "：请核对入口环境和 Node.js 要求");
    }
  }
  const jr = await packedFile(archive, "bin/jr.js", env);
  const global = await packedFile(archive, "bin/global-jr.js", env);
  return { version, digest: staticDigest(pkg, manifest, jr, global) };
}

async function install(directory: string, env: NodeJS.ProcessEnv, frozen: boolean) {
  const run = await pnpm(directory, env, directory);
  try {
    await run(["install", "--ignore-workspace", "--offline", "--config.node-linker=isolated",
      "--config.enable-global-virtual-store=false", "--config.package-import-method=copy",
      ...(frozen ? ["--prod", "--frozen-lockfile"] : ["--lockfile-only", "--no-frozen-lockfile"])]);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "pnpm install 失败";
    throw new Error(detail + "；请核对离线依赖存储 --store 和元数据缓存 --cache", { cause });
  }
}

async function check(host: Host, cwd: string, env: NodeJS.ProcessEnv) {
  const entry = host.bins["global-jr"];
  let result: unknown;
  try {
    const { stdout } = await execute(process.execPath, [entry, "check"], { cwd, env, timeout: 30_000, windowsHide: true });
    result = JSON.parse(stdout);
  } catch { throw new Error(entry + "：隔离自检失败，请核对宿主及离线依赖"); }
  if (!object(result) || result.ok !== true || result.jr !== host.version
    || result.node !== process.versions.node || result.entry !== entry) {
    throw new Error(entry + "：自检报告的版本、Node.js 或实际入口不符");
  }
}

export async function prepare(dir: string, { archive, integrity, source, store, cache }: Options): Promise<Host> {
  if (!isAbsolute(dir) || !archive?.trim() || store !== undefined && !store.trim() || cache !== undefined && !cache.trim()) {
    throw new Error("请指定绝对部署目录、原包和有效的离线存储及缓存路径");
  }
  archive = resolve(archive);
  if (store) store = resolve(store);
  if (cache) cache = resolve(cache);
  source = sourceName(source ?? "file:" + archive);
  if (!(await stat(archive)).isFile()) throw new Error(archive + "：请指定普通 JR 压缩包文件");
  const bytes = await readFile(archive);
  if ("sha512-" + hash("sha512", bytes, "base64") !== integrity) {
    throw new Error("原包 integrity 不符，请提供独立确认的 SHA-512 SRI");
  }
  const base = await realpath(dir);
  const hosts = join(base, "hosts");
  await checkDirectory(hosts, base);
  await mkdir(hosts, { recursive: true, mode: 0o700 });
  await using scratch = await mkdtempDisposable(join(hosts, ".prepare-"));
  const env = environment(scratch.path);
  const config = {
    ...env, pnpm_config_offline: "true",
    pnpm_config_store_dir: store ?? join(scratch.path, "store"),
    pnpm_config_cache_dir: cache ?? join(scratch.path, "cache"),
  };
  const original = join(scratch.path, "host.tgz");
  await writeFile(original, bytes, { flag: "wx" });
  const expected = await inspect(original, env);
  await writeFile(join(scratch.path, "package.json"), consumerManifest, { flag: "wx" });
  await writeFile(join(scratch.path, "pnpm-workspace.yaml"), workspace, { flag: "wx" });
  await install(scratch.path, config, false);
  const pin = await createRequirements()(scratch.path, "just-run");
  if (pin.kind !== "locked" || pin.source !== "file:" + original || pin.integrity !== integrity || pin.version !== expected.version) {
    throw new Error("pnpm-lock.yaml：just-run 解析与受信原包不符");
  }
  const lock = hash("sha256", await readFile(pin.lock));
  const id = hostId({ source, integrity, lock, ...expected });
  const directory = join(hosts, id);
  if (await lstat(directory).catch(absent)) return candidate(base, id);

  // 固定最终路径后才安装，避免移动破坏 pnpm 链接。只有独占创建成功才能回收这个目录。
  await mkdir(directory, { mode: 0o700 });
  try {
    for (const name of ["host.tgz", "package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml"]) {
      await rename(join(scratch.path, name), join(directory, name));
    }
    await install(directory, config, true);
    const host = await installation(directory, source, integrity);
    if (host.id !== id) throw new Error(directory + "：冻结锁或安装内容与受信原件不符");
    await verifyArchive(directory, integrity);
    await check(host, scratch.path, env);
    await verifyHost(base, host);
    await verifyArchive(directory, integrity);
    await writeFile(join(directory, "host.json"), JSON.stringify(host, null, 2) + "\n", { flag: "wx", flush: true });
    return host;
  } catch (cause) {
    try {
      await rm(directory, { recursive: true, force: true });
    } catch (cleanup) {
      const reason = cause instanceof Error ? cause.message : "准备候选失败";
      throw new AggregateError([cause, cleanup], reason + "；未能清理候选目录，请核查 " + directory, { cause });
    }
    throw cause;
  }
}
