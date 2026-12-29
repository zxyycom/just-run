import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { child, object, plainObject, text, type Json } from "@just-run/contracts/values";
import { checkDirectory, regularFile } from "@just-run/paths";
import { bundledCatalog, prepareBundled, readPackedManifest } from "./bundled.ts";
import { packageLocation, pnpmVersion, withPnpmState } from "./state.ts";
import { isLockConflict, lockStore } from "@just-run/paths/lock";

export { pnpmVersion, readPackedManifest };
export { bundledDigest, readPackedManifestBytes } from "./bundled.ts";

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
  if (typeof output !== "string" || !isAbsolute(output)) throw new Error(directory + "：需要 pnpm pack --out 绝对路径");
  const location = await packageLocation(directory);
  const run = await pnpm(location.directory);
  async function write(...options: [] | ["--json"]) {
    // 预演和素材检查完成后再确认写入目标；进程成功也要有对应的普通文件。
    if (await regularFile(output)) throw new Error(output + "：压缩包已存在，请更换输出位置");
    const result = await run(["pack", ...options, "--out", output]);
    if (!await regularFile(output)) throw new Error(output + "：pnpm pack 未生成指定的压缩包");
    return result;
  }
  return { location, preview: () => run(["pack", "--dry-run", "--json"]), write };
}

export async function runPnpm(directory: string, args: string[]): Promise<void> {
  if (args.length !== 3 || args[0] !== "pack" || args[1] !== "--out") {
    throw new Error(directory + "：需要 pnpm pack --out 绝对路径");
  }
  const { write } = await packContext(directory, args[2]);
  await write();
}

function packReport(directory: string, result: string, output?: string) {
  const invalid = new Error(directory + "：pnpm pack 未返回有效的包信息和文件列表");
  let report: unknown;
  try { report = JSON.parse(result); } catch { throw invalid; }
  if (!object(report) || !Array.isArray(report.files)) throw invalid;
  const name = text(report.name, directory + " pnpm pack name");
  const version = text(report.version, directory + " pnpm pack version");
  const filename = text(report.filename, directory + " pnpm pack filename");
  if (output && (!isAbsolute(filename) || relative(output, filename))) {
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
  return { name, version, files };
}

// 包元数据不受 JR 请求的深度和节点数限制。只复制调用方对象，归档已由 JSON.parse 生成独占树。
function packageJson(value: unknown, file: string, origin: "caller" | "archive"): Json {
  type Container = Json[] | Record<string, Json>;
  type Frame = { source: object; target?: Container; keys: (string | symbol)[]; index: number };
  const stack: Frame[] = [];
  const copies = origin === "caller" ? new Map<object, Container | null>() : undefined;
  function invalid(reason = "需要可保存的 JSON 值"): never {
    const path = stack.reduce((path, { keys, index }) => child(path, String(keys[index - 1])), file);
    throw new Error(path + "：" + reason);
  }
  function visit(item: unknown): Json {
    if (item === null || typeof item === "string" || typeof item === "boolean") return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    const array = Array.isArray(item);
    if (!array && !plainObject(item)) invalid();
    if (!copies) {
      // JSON 数字仍可能溢出。沿用同一遍历检查并定位，省去副本和判环表。
      stack.push({ source: item, keys: Object.keys(item), index: 0 });
      return item as Json;
    }
    // 只有回到当前祖先才是循环，已完成的副本可被多个位置共享。
    const known = copies.get(item);
    if (known === null) invalid("包清单不能包含循环引用");
    if (known) return known;
    const keys = Reflect.ownKeys(item);
    // 普通数组的自有键依次为连续索引和 length，不能漏掉空位或附加字段。
    if (array && (keys.pop() !== "length" || keys.length !== item.length)) invalid();
    const target: Container = array ? [] : {};
    copies.set(item, null);
    stack.push({ source: item, target, keys, index: 0 });
    return target;
  }
  const result = visit(value);
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const { source, target, keys } = frame;
    if (frame.index === keys.length) {
      if (target) copies?.set(source, target);
      stack.pop();
      continue;
    }
    const key = keys[frame.index++];
    if (typeof key !== "string" || target && !Object.prototype.propertyIsEnumerable.call(source, key)) invalid();
    const entry = visit(Reflect.get(source, key));
    if (!target) continue;
    // __proto__ 也是普通 JSON 字段，不能通过赋值改写原型。
    if (Array.isArray(target)) target.push(entry);
    else Object.defineProperty(target, key, { value: entry, writable: true, enumerable: true, configurable: true });
  }
  return result;
}

export async function planPack({ directory, manifest, metadataArchive }: {
  directory: string; manifest: unknown; metadataArchive: string;
}) {
  const file = join(directory, "package.json");
  // 在第一次等待前固定本次输入；下游改写入口和依赖时也不能改动作者对象。
  let packed = packageJson(manifest, file, "caller");
  if (!object(packed)) throw new Error(file + "：需要 Node 包清单对象");
  // 文件表中的相对路径必须以传入的作者目录为根。
  if (object(packed.publishConfig) && packed.publishConfig.directory !== undefined) {
    throw new Error(file + "：请在 publishConfig.directory 指定的交付项目内打包");
  }
  const { location, preview, write } = await packContext(directory, metadataArchive);
  const plan = packReport(directory, await preview());
  if (plan.name !== packed.name || plan.version !== packed.version) {
    throw new Error(file + "：pnpm 预演的名称或版本与作者清单不一致");
  }
  const sources = new Map<string, string>();
  const directories = new Set<string>();
  for (const path of plan.files) {
    const local = join(location.directory, path);
    const parent = dirname(local);
    if (!directories.has(parent)) {
      await checkDirectory(parent, location.directory);
      directories.add(parent);
    }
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
  if (location.workspace || packed.publishConfig !== undefined) {
    await write();
    packed = packageJson(await readPackedManifest(metadataArchive), file, "archive");
    if (!object(packed) || packed.name !== plan.name || packed.version !== plan.version) {
      throw new Error(file + "：pnpm 发布清单的名称或版本与预演不一致");
    }
  }
  return { sources, packed };
}

export async function packFiles(directory: string, output: string) {
  const { write } = await packContext(directory, output);
  return packReport(directory, await write("--json"), output);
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
