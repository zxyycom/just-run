import { AsyncLocalStorage } from "node:async_hooks";
import { relative, sep } from "node:path";

// 独立制品和挂载的源码可能各自加载本模块；环境选址和已匹配的命令词属于同一次调用。
export type LauncherInfo = {
  launcherEntry?: string; // 本次实际启动文件，用于自检和随版资源定位。
  globalLauncherEntry?: string; // 宿主明确提供的全局分派入口，供新建短命令使用。
  sourceManifest?: string;
  launcherOptions?: Record<string, unknown>;
};

type Invocation = LauncherInfo & {
  file?: string;
  consumerDir?: string; // 仅传给下一次匹配的命令，不作为环境清单。
  localLauncher?: string;
  command?: string;
};
const key = Symbol.for("just-run.environment");
const shared: typeof globalThis & { [key]?: AsyncLocalStorage<Invocation> } = globalThis;
export const invocation = shared[key] ??= new AsyncLocalStorage<Invocation>();

// 仅用于帮助中的单个参数；实际调用始终传 argv。含变量或命令替换符时不能用双引号。
export function quoteArg(word: string) {
  if (/^[\p{L}\p{N}_./:+-][\p{L}\p{N}_./:@+=-]*$/u.test(word)) return word;
  if (/^[\p{L}\p{N}_ ./@:+='-]*$/u.test(word)) return '"' + word + '"';
  const literal = process.platform === "win32" ? word.replace(/['‘’‚‛]/g, "$&$&") : word.replaceAll("'", "'\"'\"'");
  return "'" + literal + "'";
}

// 父命令转发时保留完整调用；链接提供命令名；直接运行文件时保留 Node 和实际文件路径。
export function launcher(fallback = "jr") {
  if (process.env.JR_CLI) return process.env.JR_CLI;
  if (process.env.JR_INVOKED_AS) return quoteArg(process.env.JR_INVOKED_AS);
  if (!process.argv[1]) return fallback;
  const file = relative(process.cwd(), process.argv[1]).split(sep).join("/");
  return "node " + quoteArg(file.startsWith("-") ? "./" + file : file);
}

// 查询示例和实际分派使用同一条选版前缀。root 已是完整调用，不再转义。
export function commandInvocation(root: string, command: string, version?: string) {
  const selection = version ? " --version " + quoteArg(version) : "";
  return root + selection + " " + quoteArg(command);
}
