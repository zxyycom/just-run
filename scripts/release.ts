import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtempDisposable, readdir, rename } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { checkDirectory } from "../plugins/install/artifact-store.ts";
import { authorCommand } from "../plugins/build/author.ts";
import { exactVersion } from "../plugins/install/release.ts";
import { absent } from "../plugins/install/sources.ts";
import { isStringArray, object, type Context, type Json } from "../packages/runtime/core/model.ts";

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
  const source = await ctx.get(input.project);
  if (!object(source) || typeof source.file !== "string" || !isAbsolute(source.file) || !isStringArray(source.args)) {
    throw new Error("release：需要作者请求的项目清单绝对路径和参数数组");
  }
  const project = dirname(source.file);
  const { args } = source;
  const [target, tag] = args;
  const selection = { project, sameVersion: input.sameVersion, dependencies: input.dependencies };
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
  return candidate(input, ctx, project, version, resolve(target));
}

// 所有中间产物归暂存目录所有。验收和复核都成功后，才将附件目录整体移交。
async function candidate(input: Record<string, Json>, ctx: Context, project: string, version: string, out: string) {
  await requireNewDirectory(out);
  const parent = dirname(out);
  await mkdir(parent, { recursive: true });
  await using stage = await mkdtempDisposable(join(parent, ".jr-release-"));
  const dir = join(stage.path, "build");
  const feed = join(stage.path, "feed");
  const assets = join(stage.path, "assets");
  await mkdir(assets);
  await ctx.call(input.build, { project, out: dir });
  const published = await ctx.call(input.publish, { project, dir, feed });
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
  const batch = { dir: assets, files: [zip, cli, installer] };
  const original = await ctx.call(input.checksums, batch);
  const digests = object(original) && original.digests;
  if (!object(digests) || batch.files.some(file => typeof digests[file] !== "string")) {
    throw new Error("builder.checksums：缺少附件摘要");
  }
  execFileSync(process.execPath, ["tests/distribution/release-assets.integration.ts", assets, version], {
    cwd: project, env, stdio: ["ignore", 2, 2],
  });
  // 复核磁盘清单之外，还要与验收前的摘要比对，防止附件和清单一起被换掉。
  const verified = await ctx.call(input.verify, { ...batch, verify: true });
  if (!object(verified) || !isDeepStrictEqual(verified.digests, digests)) {
    throw new Error("发行附件摘要与验收前不符");
  }
  const files = [...batch.files, "SHA256SUMS.txt"];
  const extra = (await readdir(assets)).filter(name => !files.includes(name));
  if (extra.length) throw new Error("发行目录包含未验收的附件：" + extra.join("、"));
  await requireNewDirectory(out);
  await rename(assets, out);
  return { version, out, files };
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
