import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkDirectory, regularFile } from "../install/artifact-store.ts";
import { fileSha256 } from "../../packages/runtime/io/fingerprint.ts";
import { text } from "../project/config.ts";
import { checkArtifactPaths, exactVersion } from "../install/release.ts";
import { readProjectDefinition } from "../project/manifest.ts";
import { isStringArray, plainObject } from "../../packages/runtime/core/model.ts";
import { publishArtifacts } from "./index.ts";
import { withVersion } from "./version.ts";

// 直接消费调用方选定的构建结果，不再分派项目同名的作者请求。
export async function publishFeed(input: unknown) {
  if (!plainObject(input)) throw new Error("builder.publish：需要本地发行参数");
  for (const key of Object.keys(input)) {
    if (!["project", "dir", "feed", "version"].includes(key)) throw new Error("builder.publish：不支持参数 " + key);
  }
  const project = resolve(text(input.project, "project"));
  const dir = input.dir === undefined ? undefined : text(input.dir, "dir");
  const feed = input.feed === undefined ? undefined : text(input.feed, "feed");
  if (input.version !== undefined && !exactVersion(input.version)) throw new Error("version：需要精确版本");
  const source = await readProjectDefinition(join(project, "jr.yaml"));
  const definition = input.version === undefined ? source : withVersion(source, input.version);
  return publishArtifacts(definition, { dir, feed });
}

const filename = "SHA256SUMS.txt";

// 只列指定附件，既不递归枚举输出目录，也不把大文件读入动作结果。
export async function checksums(input: unknown) {
  if (!plainObject(input)) throw new Error("builder.checksums：需要附件参数");
  for (const key of Object.keys(input)) {
    if (!["dir", "files", "verify"].includes(key)) throw new Error("builder.checksums：不支持参数 " + key);
  }
  const dir = resolve(text(input.dir, "dir"));
  const { files, verify = false } = input;
  if (typeof verify !== "boolean") throw new Error("verify：需要布尔值");
  if (!isStringArray(files) || !files.length) throw new Error("files：需要非空附件名数组");
  checkArtifactPaths([filename, ...files], "attachments");
  await checkDirectory(dir, dir);
  const path = join(dir, filename);
  const digests: Record<string, string> = Object.create(null);
  const lines: string[] = [];
  for (const file of files.toSorted()) {
    const source = join(dir, file);
    if (!await regularFile(source)) throw new Error(source + "：缺少附件");
    const sha256 = await fileSha256(source);
    digests[file] = sha256;
    lines.push(sha256 + "  " + file + "\n");
  }
  const expected = lines.join("");
  if (verify) {
    const info = await regularFile(path);
    if (info?.size !== BigInt(Buffer.byteLength(expected)) || await readFile(path, "utf8") !== expected) {
      throw new Error(path + "：附件清单或摘要不符");
    }
  } else {
    await writeFile(path, expected, { flag: "wx" });
  }
  return { path, digests };
}
