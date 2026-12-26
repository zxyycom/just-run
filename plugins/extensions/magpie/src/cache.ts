import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import * as v from "valibot";
import schema from "../resources/native.schema.json" with { type: "json" };
import { checkActive, type Gateway } from "./gateway.ts";

export const accountFields = {
  provider: v.pipe(v.string(), v.regex(new RegExp(schema.properties.provider.pattern))),
  on: v.boolean(),
};
export const routePin = v.pipe(v.string(), v.regex(/^[\x21-\x7e]+$/));
const snapshot = v.object({
  instance: v.string(),
  data: v.array(v.object({ ...accountFields, pin: v.nullable(routePin) })),
});
type Snapshot = v.InferOutput<typeof snapshot>;
export type Route = Snapshot["data"][number];

const invalidDirectory =
  "Magpie：JR_MAGPIE_CACHE_DIR 必须位于当前用户目录或系统临时目录的子目录内，且不能经过符号链接";

function within(root: string, directory: string) {
  const path = relative(root, directory);
  return path !== "" && !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

async function checkedDirectoryExists(path: string) {
  const stat = await lstat(path).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw new Error(invalidDirectory);
  });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
    throw new Error(invalidDirectory);
  }
  return stat !== undefined;
}

export async function resolveCacheFile({ file: gateway, settings }: Gateway) {
  const home = homedir();
  const temporary = tmpdir();
  const directory = resolve(await settings.cacheDir());
  // 临时目录可以位于 home 内，反之亦然；两者本身都不是私有缓存目录。
  const roots = [temporary, home];
  const base = roots.find(root => within(root, directory));
  if (!base || roots.some(root => relative(root, directory) === "")) {
    throw new Error(invalidDirectory);
  }

  const root = await realpath(base).catch(() => {
    throw new Error(invalidDirectory);
  });
  const path = relative(base, directory);
  let current = root;
  for (const part of path.split(sep)) {
    current = join(current, part);
    if (!(await checkedDirectoryExists(current))) {
      break;
    }
  }
  const file = join(root, path, "magpie.json");
  const gatewayFile = await realpath(gateway).catch(() => {
    throw new Error("Magpie：无法确认网关文件路径，请检查 gateway 设置");
  });
  if (!relative(file, gateway) || !relative(file, gatewayFile)) {
    throw new Error("Magpie：缓存文件不能与网关文件重合，请另设 cacheDir");
  }
  return file;
}

export async function readCache(file: string, instance: string, signal: AbortSignal) {
  let raw: unknown;
  try {
    if (!(await lstat(file)).isFile()) {
      return;
    }
    raw = JSON.parse(await readFile(file, { encoding: "utf8", signal }));
  } catch {
    checkActive(signal, "读取路由缓存");
    // 缓存缺失或损坏，重新识别服务。
    return;
  }
  const saved = v.safeParse(snapshot, raw);
  if (saved.success && saved.output.instance === instance) {
    return saved.output.data;
  }
}

async function replaceCache(file: string, contents: Snapshot, signal: AbortSignal) {
  checkActive(signal, "保存路由缓存");
  const temporary = file + "." + randomUUID();
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(contents), { signal });
    } finally {
      await handle.close();
    }
    checkActive(signal, "保存路由缓存");
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function saveCache(file: string, target: Gateway, data: Route[], signal: AbortSignal) {
  checkActive(signal, "保存路由缓存");
  // 发现期间目录可能发生变化，写入前重新检查已有的路径段。
  if (await resolveCacheFile(target) !== file) {
    throw new Error(invalidDirectory);
  }
  checkActive(signal, "保存路由缓存");
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await replaceCache(file, { instance: target.instance, data }, signal);
  } catch {
    checkActive(signal, "保存路由缓存");
    throw new Error("Magpie：无法保存本机路由缓存，请检查 JR_MAGPIE_CACHE_DIR");
  }
}
