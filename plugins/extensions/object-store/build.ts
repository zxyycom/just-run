import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import plugin from "./package.json" with { type: "json" };

const access = "./access.ts";
const index = "./index";

async function client(root: string, entry: string, metafile?: string) {
  const { stdout } = await promisify(execFile)("bun", [
    "--no-env-file", "build", entry, "--target=node", "--minify",
    ...(metafile ? ["--metafile=" + metafile] : []),
  ], { cwd: root, windowsHide: true, encoding: "utf8" });
  if (!stdout.trim()) throw Error("对象存储 " + entry + " 构建结果为空");
  return { content: stdout };
}

// 两个 Node 入口独立构建，全参数入口不带 Settings。
export async function resources({ root }: { root: string }) {
  return {
    "access.mjs": await client(root, access),
    "defaults.mjs": await client(root, "./defaults.ts"),
    index,
    "README.md": "./README.md",
    "docs/integration.md": "./docs/integration.md",
    "example.txt": { content: "hello" },
    "files.yaml": "./files.yaml",
  };
}

// Bun 压缩后不保留依赖的许可原文。按本次实际输入收集，不用完整插件的依赖表猜测。
async function accessModule(out: string) {
  const root = import.meta.dirname;
  const meta = join(out, "inputs.json");
  const { content } = await client(root, access, meta);
  const inputs = Object.keys(JSON.parse(await readFile(meta, "utf8")).inputs);
  await unlink(meta);
  const packages = new Set(inputs.map(file => findPackageJSON(pathToFileURL(resolve(root, file)))));
  const notices: string[] = [];
  for (const manifest of packages) {
    if (!manifest) throw Error("对象存储访问包无法定位内联模块的包清单");
    const directory = dirname(manifest);
    if (directory === root) continue;
    const file = join(directory, "LICENSE");
    if (!(await lstat(file)).isFile()) throw Error("内联依赖的许可必须是普通文件：" + file);
    const license = await readFile(file, "utf8");
    if (!license.trim() || license.includes("*/")) throw Error("许可无法作为模块注释交付：" + file);
    notices.push("\n/*! " + basename(directory) + "\n" + license + "\n*/\n");
  }
  return content + notices.sort().join("");
}

// 由同一个入口展开声明依赖；普通插件资源构建不需要加载 TypeScript。
async function accessTypes(out: string) {
  try {
    const tsc = fileURLToPath(new URL("./bin/tsc", import.meta.resolve("typescript/package.json")));
    await promisify(execFile)(process.execPath, [
      tsc, "--ignoreConfig", "--strict", "--module", "NodeNext", "--target", "ES2024", "--lib", "ES2024", "--types", "node",
      "--allowImportingTsExtensions", "--declaration", "--emitDeclarationOnly", "--stripInternal", "--noEmitOnError",
      "--rootDir", ".", "--outDir", out, access,
    ], { cwd: import.meta.dirname, windowsHide: true });
  } catch (cause) {
    // tsc 把类型错误写到 stdout，发行命令只展示异常消息。
    const detail = cause instanceof Error && "stdout" in cause && typeof cause.stdout === "string" ? cause.stdout.trim() : "";
    throw Error("对象存储 access.ts 声明生成失败：" + (detail || "请核对 TypeScript 7 和插件依赖"), { cause });
  }
}

// confirm.ts 以模块为基准读取同级 index/*.sql，不跟随链接或收录其他本地文件。
async function copyIndex(out: string) {
  const source = join(import.meta.dirname, index);
  if (!(await lstat(source)).isDirectory()) throw Error("对象存储 index 必须是本地目录");
  const sql = (await readdir(source, { withFileTypes: true })).filter(file => file.name.endsWith(".sql"));
  if (!sql.length) throw Error("对象存储 index 缺少 SQL 文件");
  await mkdir(out);
  for (const file of sql) {
    if (!file.isFile()) throw Error("对象存储索引需要普通 SQL 文件：" + file.name);
    await copyFile(join(source, file.name), join(out, file.name), constants.COPYFILE_EXCL);
  }
}

// 发行方提供新的暂存路径并负责 pack。只交付全参数客户端，不改完整插件的包名和依赖。
export async function buildAccessPackage(out: string): Promise<void> {
  if (!isAbsolute(out)) throw Error("对象存储访问包需要绝对输出路径");
  await mkdir(out);
  const main = "./access.mjs", types = "./types/access.d.ts";
  await writeFile(join(out, main), await accessModule(out), { flag: "wx" });
  await accessTypes(join(out, "types"));
  await copyIndex(join(out, index));
  const manifest = {
    name: "@just-run/object-store-access", version: plugin.version, type: "module", engines: plugin.engines,
    main, types, exports: { ".": { types, import: main } },
  };
  await writeFile(join(out, "package.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
}
