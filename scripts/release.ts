import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtempDisposable, readdir, rename } from "node:fs/promises";
import { basename, dirname, join, parse, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { absent, checkDirectory } from "@just-run/paths";
import { fileSha256 } from "@just-run/paths/fingerprint";
import { authorCommand } from "@just-run/build/author";
import { readInvocation } from "@just-run/build/inputs";
import { exactVersion } from "@just-run/sources/release";
import type { Context } from "@just-run/contracts";
import { object, type Json } from "@just-run/contracts/values";
import { packFiles } from "../plugins/pnpm/pnpm.ts";
import { buildAccessPackage } from "../plugins/extensions/object-store/build.ts";
import objectStore from "../plugins/extensions/object-store/package.json" with { type: "json" };
import { packLibrary } from "./pack-library.ts";

const usage = "用法：bun run release <新输出目录> [vX.Y.Z] | --check-version | --set-version <X.Y.Z>";

// builder.version 接受精确 SemVer；JR 发行与云端工作流只接受稳定版。
function releaseVersion(value: unknown) {
  if (!exactVersion(value) || /[-+]/.test(value)) throw new Error("JR 发行需要不含 v 的稳定版本 X.Y.Z");
  return value;
}

async function requireNewDirectory(path: string) {
  await checkDirectory(dirname(path), parse(path).root);
  if (await lstat(path).catch(absent)) throw new Error(path + "：发行输出已存在，请指定新目录");
}

// 仓库决定随版内容和验收方式。版本、构建与发行动作由请求绑定，上传留给工作流。
export async function prepareRelease(input: Json, ctx: Context) {
  if (!object(input)) throw new Error(usage);
  const { file, args } = await readInvocation(input, ctx);
  const directory = dirname(file);
  const [target, tag] = args;
  const selection = { directory, sameVersion: input.sameVersion, dependencies: input.dependencies };
  if (target === "--set-version" && args.length === 2) {
    return ctx.call(input.version, { ...selection, version: releaseVersion(tag), write: true });
  }
  const check = target === "--check-version" && args.length === 1;
  if (!check && (!target?.trim() || target.startsWith("-") || target.includes("\0") || args.length > 2)) {
    throw new Error(usage);
  }
  const result = await ctx.call(input.version, selection);
  if (!object(result)) throw new Error("builder.version：缺少项目版本");
  const version = releaseVersion(result.version);
  if (check) return result;
  if (tag !== undefined && tag !== "v" + version) throw new Error(`标签 ${tag} 与项目版本不符，期望 v${version}`);
  return candidate(input, ctx, directory, version, resolve(target));
}

// 三个可选包只进入附件目录，不向 JR 安装包或发行源添加插件。
async function packModules(directory: string, stage: string, dir: string, assets: string, version: string) {
  async function pack(source: string, name: string, expected: string) {
    if (!exactVersion(expected)) throw new Error(name + "：发行附件需要精确包版本");
    const file = `just-run-${name}-${expected}.tgz`;
    const result = await packFiles(source, join(assets, file));
    if (result.name !== "@just-run/" + name || result.version !== expected) {
      throw new Error(file + "：pnpm 制包身份与发行选择不符");
    }
    return file;
  }
  const settings = await pack(join(dir, "packages/settings"), "settings", version);
  const access = join(stage, "access");
  await buildAccessPackage(access);
  const client = await pack(access, "object-store-access", objectStore.version);
  const metrics = await packLibrary(join(directory, "plugins/extensions/metrics"), assets);
  return [settings, client, basename(metrics)];
}

// 所有中间产物归暂存目录所有。验收和复核都成功后，才将附件目录整体移交。
async function candidate(input: Record<string, Json>, ctx: Context, directory: string, version: string, out: string) {
  await requireNewDirectory(out);
  const parent = dirname(out);
  await mkdir(parent, { recursive: true });
  await using stage = await mkdtempDisposable(join(parent, ".jr-release-"));
  const dir = join(stage.path, "build");
  const feed = join(stage.path, "feed");
  const assets = join(stage.path, "assets");
  await mkdir(assets);
  await ctx.call(input.build, { directory, out: dir });
  const published = await ctx.call(input.publish, { directory, dir, feed });
  if (!object(published) || published.name !== "just-run" || published.version !== version) {
    throw new Error(`builder.publish：发行源与项目不符，期望 just-run@${version}`);
  }
  const zip = "just-run-" + version + ".zip";
  const cli = "just-run.min.mjs";
  const installer = "just-run.install.mjs";
  await ctx.call(input.bundle, { target: "bundle", jr: dir, out: join(assets, installer) });
  await copyFile(join(dir, cli), join(assets, cli), constants.COPYFILE_EXCL);
  // 只传查找工具和创建临时目录所需的环境，不继承用户的压缩选项和 Node 预加载。
  const { PATH, SystemRoot, TMPDIR, TEMP, TMP } = process.env;
  const env = { PATH, SystemRoot, TMPDIR, TEMP, TMP };
  execFileSync("zip", ["-qr", join(assets, zip), "jr.yaml", version], {
    cwd: feed, env, stdio: ["ignore", 2, 2], timeout: 60_000,
  });
  const modules = await packModules(directory, stage.path, dir, assets, version);
  const batch = { dir: assets, files: [zip, cli, installer, ...modules] };
  const original = await ctx.call(input.checksums, batch);
  const digests = object(original) && original.digests;
  if (!object(digests) || batch.files.some(file => typeof digests[file] !== "string")) {
    throw new Error("builder.checksums：缺少附件摘要");
  }
  // 把首次生成的清单摘要交给工作流，用于消费前后和正式发布前复核原件。
  const manifest = "SHA256SUMS.txt";
  const sumsHash = await fileSha256(join(assets, manifest));
  execFileSync(process.execPath, ["tests/distribution/release-assets.integration.ts", assets, version], {
    cwd: directory, env, stdio: ["ignore", 2, 2],
  });
  // 复核磁盘清单之外，还要与验收前的摘要比对，防止附件和清单一起被换掉。
  const verified = await ctx.call(input.verify, { ...batch, verify: true });
  if (!object(verified) || !isDeepStrictEqual(verified.digests, digests)) {
    throw new Error("发行附件摘要与验收前不符");
  }
  const files = [...batch.files, manifest];
  const entries = await readdir(assets, { withFileTypes: true });
  if (entries.length !== files.length || entries.some(entry => !entry.isFile() || !files.includes(entry.name))) {
    throw new Error("验收后发行目录的文件集合或类型不符，期望：" + files.join("、"));
  }
  await requireNewDirectory(out);
  await rename(assets, out);
  return { version, out, files, sumsHash };
}

if (import.meta.main) {
  const manifest = resolve(import.meta.dirname, "../jr.yaml");
  // 作者请求会按清单再次导入本模块，先完成模块初始化再等待动作。
  authorCommand(manifest, "release", process.argv.slice(2)).then(result => {
    console.log(JSON.stringify(result));
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
