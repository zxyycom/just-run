import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { isStringArray, object, readQuotas } from "../../packages/runtime/core/model.ts";
import { isDeviceName } from "../pnpm/package-name.ts";

type Overrides = { port?: number; data?: string };
export type SiteOptions = { port?: string; data?: string };

function fields(value: unknown, names: string[], at: string): asserts value is Record<string, unknown> {
  if (!object(value)) throw new Error(at + " 需要对象");
  const unsupported = Object.keys(value).find(key => !names.includes(key));
  if (unsupported !== undefined) throw new Error(`${at} 只接受以下字段：${names.join("、")}；不支持 ${unsupported}`);
}

function port(value: string) {
  if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535) throw new Error("port 必须是 1–65535 的整数");
  return Number(value);
}

async function info(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export async function checkDirectory(path: string) {
  const item = await info(path);
  if (item && !item.isDirectory()) throw new Error(path + " 必须是普通目录，不能使用链接");
}

async function document(path: string) {
  if (!(await info(path))?.isFile()) throw new Error(path + " 必须是普通文件");
  const text = await readFile(path, "utf8");
  try {
    return path.endsWith(".json") ? JSON.parse(text) as unknown : parse(text) as unknown;
  } catch {
    throw new Error(path + " 格式错误");
  }
}

// 部署只接受可搬移的服务参数；身份、接入和插件授权由现场管理员另行处理。
async function defaults(root: string) {
  await checkDirectory(join(root, "defaults"));
  const spec = await document(join(root, "defaults", "deployment.json"));
  fields(spec, ["config"], "deployment.json");
  if (spec.config === undefined) return;
  const path = spec.config;
  if (typeof path !== "string" || !/\.(yaml|yml|json)$/.test(path) ||
      path.split("/").some(part => !part || part === ".." || part === "." || /[\\:]/.test(part))) {
    throw new Error("config 需要项目内服务配置路径");
  }
  const parts = path.split("/");
  let parent = join(root, "project");
  await checkDirectory(parent);
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    await checkDirectory(parent);
  }
  const value = await document(join(root, "project", path));
  fields(value, ["listen", "state", "init", "site"], path);
  const { listen, state = "jobs.json", init, site = [] } = value;
  const address = typeof listen === "string" && /^127\.0\.0\.1:(\d+)$/.exec(listen);
  if (!address) throw new Error(path + " listen 需要 127.0.0.1:端口");
  if (typeof state !== "string" || !/^[a-zA-Z0-9_-]+\.json$/.test(state) || isDeviceName(state)) {
    throw new Error(path + " state 需要可移植的 JSON 文件名");
  }
  if (!isStringArray(site) || new Set(site).size !== site.length || site.some(k => k !== "port" && k !== "data")) {
    throw new Error(path + " site 需要不重复的可调字段列表：port、data");
  }
  if (init !== undefined) fields(init, ["limits"], path + " init");
  const limits = init?.limits === undefined ? undefined : readQuotas(init.limits, path + " init.limits", "limits");
  return { port: port(address[1]), state, site, limits };
}

async function overrides(root: string) {
  await checkDirectory(join(root, "settings"));
  const file = join(root, "settings", "site.json");
  const value = await info(file) ? await document(file) : {};
  fields(value, ["port", "data"], "settings/site.json");
  return value;
}

async function resolveSite(service: Awaited<ReturnType<typeof defaults>>, root: string, input: Record<string, unknown>) {
  for (const name of Object.keys(input)) {
    if (!service?.site.includes(name)) throw new Error(name + " 未声明为现场可调字段");
  }
  if (!service) return;
  const chosen = input.port === undefined ? service.port : input.port;
  if (typeof chosen !== "number" || !Number.isInteger(chosen) || chosen < 1 || chosen > 65535) throw new Error("port 必须是 1–65535 的整数");
  const data = input.data === undefined ? "data" : input.data;
  if (typeof data !== "string" || !/^[\p{L}\p{N}_-]+$/u.test(data) || /^(jr|project|defaults|settings)$/i.test(data) || isDeviceName(data)) {
    throw new Error("data 需要安装根下独立的目录名");
  }
  await checkDirectory(join(root, data));
  const values = { port: chosen, data };
  const sources = { port: input.port === undefined ? "default" : "site", data: input.data === undefined ? "default" : "site" };
  return { ...service, values, sources };
}

export async function validateSite(stage: string) {
  await resolveSite(await defaults(stage), stage, {});
}

export async function prepareSite(stage: string, directory: string, upgrade: boolean, options: SiteOptions) {
  if (upgrade && (options.port !== undefined || options.data !== undefined)) {
    throw new Error("升级保留现场设置，请另行修改 port 和 data");
  }
  const service = await defaults(stage);
  if (upgrade) {
    await checkDirectory(directory);
    const input = await overrides(directory);
    const next = await resolveSite(service, directory, input);
    const previous = await defaults(directory);
    if (previous && previous.state !== next?.state) {
      const current = await resolveSite(previous, directory, input);
      if (current) {
        const file = join(directory, current.values.data, previous.state);
        if (await info(file) || await info(file + ".journal")) {
          throw new Error("新版 state 不再使用原状态 " + file + "；请保留原文件名或先按恢复流程处理");
        }
      }
    }
    return;
  }
  const changes: Overrides = {};
  if (options.port !== undefined) changes.port = port(options.port);
  if (options.data !== undefined) changes.data = options.data;
  await resolveSite(service, stage, changes);
  if (Object.keys(changes).length) {
    await mkdir(join(stage, "settings"), { mode: 0o700 });
    await writeFile(join(stage, "settings", "site.json"), JSON.stringify(changes) + "\n", { flag: "wx", mode: 0o600 });
  }
}

export async function writeJson(file: string, value: unknown) {
  const temp = join(dirname(file), randomUUID() + ".tmp");
  const handle = await open(temp, "wx", 0o600);
  try {
    {
      await using owned = handle;
      await owned.writeFile(JSON.stringify(value, null, 2) + "\n");
    }
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
}

export async function siteSettings(root: string, args: string[] = []) {
  const input = await overrides(root);
  const [action, name, value] = args;
  if (args.length) {
    if (name !== "port" && name !== "data") throw new Error("settings [set <port|data> <值> | unset <port|data>]");
    if (action === "set" && args.length === 3) input[name] = name === "port" ? port(value) : value;
    else if (action === "unset" && args.length === 2) delete input[name];
    else throw new Error("settings [set <port|data> <值> | unset <port|data>]");
  }
  const result = await resolveSite(await defaults(root), root, input);
  if (!result) throw new Error("此应用未声明服务配置；使用 jr <命令> 调用随包 JR");
  if (args.length) {
    if (!result.site.includes(name)) throw new Error(name + " 未声明为现场可调字段");
    await mkdir(join(root, "settings"), { recursive: true, mode: 0o700 });
    await writeJson(join(root, "settings", "site.json"), input);
  }
  return result;
}
