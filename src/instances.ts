import { randomBytes } from "node:crypto";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { connect, endpoint } from "./client.ts";
import { readDocument } from "./config.ts";
import { object } from "./model.ts";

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

export async function configureInstance(name: string, listen: string, autoStart: boolean) {
  const url = endpoint(listen, true);
  if (!/:\d+\/?$/.test(listen)) throw new Error("listen 需要指定端口");
  if (typeof autoStart !== "boolean") throw new Error("autoStart 需要布尔值");
  const dir = await directory(name, true);
  const config = join(dir, "service.yaml");
  const address = url.host + (url.port ? "" : ":80");
  const settings = "listen: '" + address + "'\nstate: jobs.json\nauth:\n  local: true\nautoStart: " + autoStart + "\n";
  const options = { flag: "wx", mode: 0o600 };
  await writeFile(join(dir, "admin.key"), randomBytes(32).toString("hex"), options);
  await writeFile(config, settings, options);
  return { name, config, listen: address, autoStart };
}

export async function connectInstance(name: string, options: {
  tokenEnv?: string; start?: boolean; connectOnly?: boolean;
} = {}) {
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
  const start = !options.connectOnly && (options.start || settings.autoStart);
  return connect({ config, tokenEnv: options.tokenEnv, start }, settings);
}
