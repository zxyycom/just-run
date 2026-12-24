import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyInstallation } from "./managed.ts";
import { checkDirectory, siteSettings, writeJson } from "./site.ts";

const root = import.meta.dirname;
const settings = join(root, "settings");
const home = join(settings, "jr-home");

// 固定项目和 JR 入口。复用 JR 自己的信号处理、退出状态和管理协议。
async function run(args: string[]) {
  const entry = join(root, "jr", "just-run.min.mjs");
  process.chdir(join(root, "project"));
  process.env.JR_HOME = home;
  process.env.JR_INVOKED_AS = "global-jr";
  process.argv = [process.execPath, entry, ...args];
  await import(pathToFileURL(entry).href);
}

async function ensureAdminKey(file: string) {
  const handle = await open(file, "wx", 0o600).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    if (!(await lstat(file)).isFile()) throw new Error("本机管理密钥必须是普通文件");
  });
  if (!handle) return;
  try {
    await using owned = handle;
    await owned.writeFile(randomBytes(32).toString("hex"));
  } catch (error) {
    await rm(file, { force: true });
    throw error;
  }
}

async function start(args: string[]) {
  const [mode, ...rest] = args;
  if (mode !== undefined && mode !== "jr" && mode !== "settings") throw new Error("用法：node start.mjs [settings | jr <命令>]");
  if ((await verifyInstallation(root)).kind !== "app") throw new Error("需要应用安装根");
  if (mode === "settings") {
    const { values, sources, site } = await siteSettings(root, rest);
    console.log(JSON.stringify({ values, sources, site }));
    return;
  }
  await checkDirectory(settings);
  await checkDirectory(home);
  if (mode === "jr") return run(rest);
  const { values, state, limits } = await siteSettings(root);
  const data = join(root, values.data);
  const dir = join(data, ".jr-instance");
  await checkDirectory(dir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // 本机管理身份由首次启动创建，之后复用。
  await ensureAdminKey(join(dir, "admin.key"));
  const config = join(dir, "service.json");
  await writeJson(config, {
    listen: "127.0.0.1:" + values.port, state: "../" + state, auth: { local: true },
    init: limits ? { limits } : undefined,
  });
  process.env.JR_APP_DATA = data;
  await run(["serve", config]);
}

start(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
