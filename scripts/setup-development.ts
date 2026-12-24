import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { developmentPlugins, readPluginPreparation, root } from "./dev-plugins.ts";

function pnpm(directory: string, args: string[]): Promise<void> {
  // Windows 常用 .cmd 入口。只将本脚本的固定参数交给 cmd，目标目录通过 cwd 传递。
  const windows = process.platform === "win32";
  const command = windows ? process.env.ComSpec || "cmd.exe" : "pnpm";
  const commandArgs = windows ? ["/d", "/s", "/c", `pnpm ${args.join(" ")}`] : args;
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    const name = key.toLowerCase();
    if (name === "npm_config_workspace_dir" || name === "pnpm_config_verify_deps_before_run") delete env[key];
  }
  // pnpm 11 的 run 默认会尝试安装；插件准备必须早于本脚本显式触发的冻结安装。
  env.pnpm_config_verify_deps_before_run = "false";
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, commandArgs, { cwd: directory, env, stdio: "inherit", windowsHide: true });
    child.once("error", error => reject(new Error(`无法在 ${directory} 运行 pnpm: ${error.message}`, { cause: error })));
    child.once("exit", (code, signal) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${directory}: pnpm ${args.join(" ")} 失败 (${signal || code})`));
    });
  });
}

async function prepare(directory: string, requiresLock: boolean, hook = false): Promise<void> {
  const hasLock = existsSync(join(directory, "pnpm-lock.yaml"));
  if (requiresLock && !hasLock) {
    throw new Error(`${directory}: 缺少 pnpm-lock.yaml，无法冻结安装`);
  }
  const scope = existsSync(join(directory, "pnpm-workspace.yaml")) ? [] : ["--ignore-workspace"];
  if (hook) await pnpm(directory, [...scope, "run", "setup:dev"]);
  if (hasLock) await pnpm(directory, ["install", "--frozen-lockfile", "--ignore-scripts", ...scope]);
}

async function prepareSelectedPlugin(name: string): Promise<void> {
  const directory = join(root, "plugins", name);
  const { hasDependencies, hasSetupHook } = readPluginPreparation(directory);
  await prepare(directory, hasDependencies, hasSetupHook);
}

export async function preparePlugin(name: string): Promise<void> {
  developmentPlugins([name]);
  await prepareSelectedPlugin(name);
}

async function main(args: string[]): Promise<void> {
  if (args.length === 1 && args[0] === "default") {
    const { defaults } = developmentPlugins();
    await prepare(root, true);
    for (const name of defaults) await prepareSelectedPlugin(name);
    return;
  }
  if (args[0] === "plugin" && args.length > 1) {
    const names = [...new Set(args.slice(1))];
    developmentPlugins(names);
    for (const name of names) await prepareSelectedPlugin(name);
    return;
  }
  throw new Error("用法：bun run setup:dev 或 bun run setup:plugin <名称...>");
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
