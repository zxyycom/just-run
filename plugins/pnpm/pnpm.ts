import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { asJson } from "@just-run/contracts/json";
import { object } from "@just-run/contracts/values";
import { checkDirectory, regularFile } from "@just-run/paths";
import { bundledCatalog, prepareBundled, readPackedManifest } from "./bundled.ts";
import { packageLocation, pnpmVersion, withPnpmState } from "./state.ts";
import { isLockConflict, lockStore } from "@just-run/paths/lock";

export { pnpmVersion, readPackedManifest };
export { bundledDigest } from "./bundled.ts";

type Operation = {
  directory: string;
  operation: "install" | "add" | "update" | "remove";
  target?: string;
  frozenLockfile?: boolean;
  latest?: boolean;
};

// 不经 shell、Corepack 下载或 Windows 的 .cmd/.ps1 包装器。
function executable(directory: string) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    if (process.platform === "win32") {
      const cli = join(dir, "node_modules/pnpm/bin/pnpm.mjs");
      if (existsSync(cli)) return { file: process.execPath, args: [cli] };
    }
    const file = join(dir, process.platform === "win32" ? "pnpm.exe" : "pnpm");
    if (existsSync(file)) return { file, args: [] };
  }
  throw new Error(directory + "：请先在 PATH 中提供 pnpm " + pnpmVersion);
}

export async function pnpm(directory: string, environment = process.env, versionDirectory?: string) {
  const cli = executable(directory);
  const env: NodeJS.ProcessEnv = {
    ...environment, COREPACK_ENABLE_NETWORK: "0", COREPACK_ENABLE_AUTO_PIN: "0", COREPACK_ENABLE_PROJECT_SPEC: "0",
    // 11.9.0 连 --version 也会加载配置；禁用切版、安装管理器和自定义钩子。
    pnpm_config_pm_on_fail: "ignore", pnpm_config_ignore_pnpmfile: "true", pnpm_config_ignore_scripts: "true",
    pnpm_config_update_notifier: "false",
  };
  // 不能沿用启动 JR 的另一个工作区；11.x 不再读取 npm_config_offline/store_dir。
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "npm_config_workspace_dir") delete env[key];
  }
  for (const key of ["offline", "store_dir"]) {
    const name = "pnpm_config_" + key;
    env[name] ??= env[name.toUpperCase()] ?? env["npm_config_" + key] ?? env["NPM_CONFIG_" + key.toUpperCase()];
  }
  async function execute(cwd: string, args: string[], command: string) {
    try {
      const result = await promisify(execFile)(cli.file, [...cli.args, ...args], {
        cwd, env, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
      });
      return result.stdout.trim();
    } catch (error) {
      // 原始输出和命令行可能含有私有地址与凭据，只带出错误码。
      const output = object(error) ? [error.code, error.stdout, error.stderr].join("\n") : "";
      const code = output.match(/\b(?:ERR_PNPM_[A-Z0-9_]+|ENOENT|EACCES|EPERM)\b/)?.[0];
      throw new Error(directory + "：pnpm " + command + " 失败" + (code ? " (" + code + ")" : "")
        + "，请核对 pnpm " + pnpmVersion + "、依赖来源、工作区成员与锁文件");
    }
  }
  if (await execute(versionDirectory ?? dirname(cli.file), ["--version"], "--version") !== pnpmVersion) {
    throw new Error(directory + "：请使用 pnpm " + pnpmVersion + "，JR 不自动安装或切换包管理器");
  }
  // remove 不接受 --ignore-scripts/--offline；用所有操作均支持的配置参数。
  // 即使父进程在 CI 下，存储不兼容也必须停止，不能自动清空共享模块。
  return (args: string[]) => execute(directory, [
    "pm", "--dir", directory, "--config.ignore-pnpmfile=true", "--config.ignore-scripts=true",
    "--config.pm-on-fail=ignore", "--config.runtime-on-fail=error", "--config.update-notifier=false",
    "--config.ci=false", "--config.confirm-modules-purge=true", ...args,
  ], args[0]);
}

async function packContext(directory: string, output: string) {
  if (!isAbsolute(output)) throw new Error(directory + "：需要 pnpm pack --out 绝对路径");
  const location = await packageLocation(directory);
  return { location, run: await pnpm(location.directory) };
}

export async function runPnpm(directory: string, args: string[]): Promise<void> {
  if (args.length !== 3 || args[0] !== "pack" || args[1] !== "--out") {
    throw new Error(directory + "：需要 pnpm pack --out 绝对路径");
  }
  const { run } = await packContext(directory, args[2]);
  await run(args);
}

function packReport(directory: string, result: string, output?: string) {
  const invalid = new Error(directory + "：pnpm pack 未返回有效的包信息和文件列表");
  let report: unknown;
  try { report = JSON.parse(result); } catch { throw invalid; }
  if (!object(report) || typeof report.name !== "string" || typeof report.version !== "string"
    || typeof report.filename !== "string" || !Array.isArray(report.files)) throw invalid;
  if (output && (!isAbsolute(report.filename) || relative(output, report.filename))) {
    throw new Error(directory + "：pnpm pack 输出路径与指定位置不一致");
  }
  const files = new Set<string>();
  for (const item of report.files) {
    if (!object(item) || typeof item.path !== "string") throw invalid;
    const path = item.path.split(sep).join("/");
    if (/[\\:\0]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..")
      || files.has(path)) throw invalid;
    files.add(path);
  }
  if (!files.has("package.json")) throw invalid;
  return { name: report.name, version: report.version, files };
}

export async function planPack({ directory, manifest, metadataArchive }: {
  directory: string; manifest: Record<string, unknown>; metadataArchive: string;
}) {
  const { location, run } = await packContext(directory, metadataArchive);
  const plan = packReport(directory, await run(["pack", "--dry-run", "--json"]));
  const file = join(directory, "package.json");
  if (plan.name !== manifest.name || plan.version !== manifest.version) {
    throw new Error(file + "：pnpm 预演的名称或版本与作者清单不一致");
  }
  const sources = new Map<string, string>();
  for (const path of plan.files) {
    const local = join(location.directory, path);
    await checkDirectory(dirname(local), location.directory);
    if (await regularFile(local)) {
      sources.set(path, local);
      continue;
    }
    // pnpm 会为缺少许可证的成员选入工作区根的许可证。只认预演点名的顶层普通文件，
    // 不沿父目录搜索，也不让后续的真实 pack 跟随许可证链接。
    if (location.workspace && location.root !== location.directory && /^LICEN[CS]E(?:\.[^/]+)?$/i.test(path)) {
      const license = join(location.root, path);
      if (await regularFile(license)) {
        sources.set(path, license);
        continue;
      }
    }
    throw new Error(directory + "：缺少 pnpm 选中的文件 " + path);
  }
  // 预演不返回发布清单。仅在需要工作区解析或发布覆盖时让 pnpm 在原上下文生成它。
  let published: unknown = manifest;
  if (location.workspace || manifest.publishConfig !== undefined) {
    await run(["pack", "--out", metadataArchive]);
    published = await readPackedManifest(metadataArchive);
  }
  // 下游会改写入口和依赖，交付清单不能与作者清单共享对象。
  const packed = asJson(published, file);
  if (!object(packed) || packed.name !== plan.name || packed.version !== plan.version) {
    throw new Error(file + "：pnpm 发布清单的名称或版本与预演不一致");
  }
  return { sources, packed };
}

export async function packFiles(directory: string, output: string) {
  const { run } = await packContext(directory, output);
  return packReport(directory, await run(["pack", "--json", "--out", output]), output);
}

export async function withPnpm<T>(input: Operation, apply: () => Promise<T>, resources?: string): Promise<T> {
  const { operation, target, frozenLockfile, latest } = input;
  if ((!target && (operation === "add" || operation === "remove")) || target?.startsWith("-")) {
    throw new Error(input.directory + "：pnpm " + operation + " 需要明确的包目标");
  }
  if (frozenLockfile && (operation !== "install" || target)) {
    throw new Error(input.directory + "：--frozen-lockfile 仅用于无目标的 install");
  }
  const location = await packageLocation(input.directory);
  // 只借用根清单的进程互斥端点，不经 store 写入。根清单尚不存在时也使用同一把锁。
  const guard = await lockStore(join(location.root, "package.json")).catch((cause: unknown) => {
    if (!isLockConflict(cause)) throw cause;
    throw new Error(location.root + "：无法独占 pnpm 工作区，请检查并行操作后重试", { cause });
  });
  try {
    const run = await pnpm(location.directory);
    // 以成员为 cwd，让 pnpm 自己匹配工作区；不把目录名插入 glob 表达式。
    const filter = location.workspace ? ["--filter", ".", "--fail-if-no-match"] : [];
    if (location.workspace) {
      const output = await run(["list", "--depth=-1", "--json", ...filter]);
      let selected: unknown;
      try {
        selected = JSON.parse(output);
      } catch {
        throw new Error(location.directory + "：pnpm list 未返回有效 JSON，无法确认工作区成员");
      }
      if (!Array.isArray(selected) || selected.length !== 1 || !object(selected[0])
        || typeof selected[0].path !== "string" || !isAbsolute(selected[0].path) || relative(location.directory, selected[0].path)) {
        throw new Error(location.directory + "：请确认 pnpm 工作区只选中目标成员");
      }
    }
    // 用户级 config.yaml 也能改写虚拟仓位置。强制使用本次备份覆盖的目录。
    const args = [operation, ...filter, "--config.enable-global-virtual-store=false",
      "--config.virtual-store-dir=" + join(location.root, "node_modules", ".pnpm")];
    if (frozenLockfile) args.push("--frozen-lockfile");
    if (operation === "update" && latest) args.push("--latest");
    if (target) args.push("--", target);
    // 随版包本身不合格时还没动工作区，不应备份再替换用户的 node_modules。
    const bundled = resources && !frozenLockfile && (operation === "install" || operation === "add")
      ? { operation, target, bundles: await bundledCatalog(resources) } : undefined;
    let rollback: (() => Promise<void>) | undefined;
    try {
      return await withPnpmState(location, !!frozenLockfile, async () => {
        if (bundled?.bundles.length) rollback = await prepareBundled(location, bundled, {
          async pack(directory, output) {
            const pack = await pnpm(directory);
            await pack(["pack", "--out", output]);
          },
          workspaceLinking: () => run(["config", "get", "link-workspace-packages"]),
          listWorkspace: name => run(["list", "--depth=-1", "--json", "--filter", name]),
        });
        return run(args);
      }, apply);
    } catch (error) {
      try { await rollback?.(); } catch (cause) {
        throw new AggregateError([error, cause], location.root + "：随版包回滚失败，请核对 .jr-bundled", { cause: error });
      }
      throw error;
    }
  } finally {
    await guard.unlock();
  }
}
