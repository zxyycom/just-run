import { randomBytes } from "node:crypto";
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { endpoint, launchService, openClient } from "./client.ts";
import { readDocument } from "@just-run/dsl/document";
import { object } from "@just-run/contracts/values";

// 显式 --config 指向同一共享实例时也不能让调用方替换部署程序。
export async function instanceName(config: string) {
  const home = process.env.JR_HOME ?? join(homedir(), ".jr");
  function match(target: string) {
    const name = basename(dirname(target));
    if (name && !relative(join(home, "instances", name, "service.yaml"), target)) return name;
  }
  // 也识别经目录别名传入的共享配置；命中后仍由 directory 校验原实例路径。
  return match(resolve(config)) ?? match(await realpath(config));
}

// 不经项目发现或安装器。相对 JR_HOME 会把启动授权交给当前工作目录。
async function directory(name: string, create: boolean) {
  if (typeof name !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(name)) {
    throw new Error("实例名需小写字母开头，限 64 位小写字母、数字、-、_，不能是设备名");
  }
  const selected = process.env.JR_HOME ?? join(homedir(), ".jr");
  if (!isAbsolute(selected) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(selected))) {
    throw new Error("受信实例需要本机绝对路径 JR_HOME");
  }
  const home = resolve(selected);
  const root = join(home, "instances");
  const target = join(root, name);
  for (const path of [home, root, target]) {
    if (create) {
      if (path === target) {
        await mkdir(path, { mode: 0o700 }).catch(error => {
          if (error.code !== "EEXIST") throw error;
          throw new Error(path + "：实例目录已存在，不覆盖");
        });
      } else await mkdir(path, { recursive: true, mode: 0o700 });
    }
    const info = await lstat(path).catch(error => {
      if (error.code !== "ENOENT") throw error;
      throw new Error(name + "：未授权实例，请先用 service configure " + name + " --listen 回环地址:端口");
    });
    if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o022)))) {
      throw new Error(path + "：受信实例需要当前用户拥有且其他用户不可写的普通目录");
    }
  }
  return target;
}

export function idleTimeout(value: unknown) {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new Error("idleTimeoutMs 需要 1–2147483647 的整数毫秒数");
  }
  return value;
}

export async function configureInstance(name: string, listen: string, autoStart: boolean, idleTimeoutMs?: number) {
  const url = endpoint(listen, true);
  if (!/:\d+\/?$/.test(listen)) throw new Error("listen 需要指定端口");
  if (typeof autoStart !== "boolean") throw new Error("autoStart 需要布尔值");
  const timeout = idleTimeout(idleTimeoutMs);
  if (timeout !== undefined && !autoStart) throw new Error("--idle-timeout-ms 需要 --auto-start");
  const dir = await directory(name, true);
  const config = join(dir, "service.yaml");
  const address = url.host + (url.port ? "" : ":80");
  const settings = "listen: '" + address + "'\nstate: jobs.json\nauth:\n  local: true\nautoStart: " + autoStart + "\n";
  const options = { flag: "wx", mode: 0o600 };
  await writeFile(join(dir, "admin.key"), randomBytes(32).toString("hex"), options);
  await writeFile(config, settings + (timeout === undefined ? "" : "idleTimeoutMs: " + timeout + "\n"), options);
  return { name, config, listen: address, autoStart, ...(timeout !== undefined && { idleTimeoutMs: timeout }) };
}

// 只在锁内确认拒连后解析已启用的发行锁。只读校验这一个制品，不安装、不查 PATH。
async function globalHost(config: string) {
  const { directory, globalPins, materializeArtifact } = await import("@just-run/sources/cache");
  const { checkRuntime } = await import("@just-run/sources/release");
  try {
    const candidates = Object.values(await globalPins()).filter(pin => pin.exports.cli?.["global-jr"]);
    const [pin] = candidates;
    const spec = pin?.exports.cli?.["global-jr"];
    if (candidates.length !== 1 || pin.name !== "just-run" || !spec) {
      throw new Error("需要在 JR_HOME 唯一启用导出 global-jr 的 just-run 发行版，请核对 jr.yaml 和 jr.lock");
    }
    const path = typeof spec === "string" ? spec : spec.module;
    const entry = join(directory(pin), path);
    // 具名服务将由锁中的 JR 启动，不能拿来访项目的 JR 版本作比较。
    checkRuntime(pin.runtime, pin.source, pin.version);
    await materializeArtifact(entry, pin.artifacts[path], pin.source, false);
    return { entry, version: pin.version };
  } catch (cause) {
    throw new Error(config + "：无法使用全局 JR 宿主：" + (cause instanceof Error ? cause.message : "请核对安装"), { cause });
  }
}

async function instanceSettings(name: string) {
  const config = join(await directory(name, false), "service.yaml");
  const info = await lstat(config);
  if (!info.isFile() || info.nlink !== 1 || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o022)))) {
    throw new Error(config + "：需要当前用户受保护的普通配置文件");
  }
  const settings = await readDocument(config);
  if (!object(settings) || !object(settings.auth) || settings.auth.local !== true ||
      typeof settings.autoStart !== "boolean") {
    throw new Error(config + "：实例需要 auth.local: true 和布尔 autoStart");
  }
  return { config, settings, autoStart: settings.autoStart, timeout: idleTimeout(settings.idleTimeoutMs) };
}

export async function connectInstance(name: string, options: {
  tokenEnv?: string; start?: boolean; connectOnly?: boolean;
} = {}) {
  const { config, settings, autoStart, timeout } = await instanceSettings(name);
  const start = !options.connectOnly && (options.start || autoStart);
  async function launch() {
    const host = await globalHost(config);
    const current = await instanceSettings(name);
    if (current.config !== config || !isDeepStrictEqual(current.settings, settings)) {
      throw new Error(config + "：实例配置已变化，请重新连接");
    }
    await launchService(config, { ...host, name, idle: !options.start && timeout !== undefined });
  }
  return openClient({ config, tokenEnv: options.tokenEnv }, { settings, launch: start ? launch : undefined });
}
