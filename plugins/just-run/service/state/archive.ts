import { hash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { checkDirectory, regularFile } from "../../../install/artifact-store.ts";
import { activateProject, type ActionPlan, type prepareProject } from "./project.ts";
import { object } from "../../../../packages/runtime/core/model.ts";
import { packageName } from "../../../pnpm/package-name.ts";

type Archive = Awaited<ReturnType<typeof prepareProject>>["archive"];

export function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

// 先写完整的私有文件再以最终名称发布。不会覆盖同名旧件，也不将执行副本硬链到归档。
export async function publishFile(path: string, data: string | Buffer) {
  const temp = path + "." + randomUUID() + ".part";
  try {
    await writeFile(temp, data, { flag: "wx", flush: true, mode: 0o600 });
    await link(temp, path);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export function archiveId(archive: Archive) {
  return hash("sha256", JSON.stringify(archive));
}

async function verified(path: string, id: string) {
  const data = await readFile(path);
  if (hash("sha256", data) !== id) throw new Error("接入原件摘要不符：" + id);
  return data;
}

async function readObject(dir: string, id: string) {
  if (!isDigest(id)) throw new Error("接入原件标识无效");
  const path = join(dir, id);
  if (!await regularFile(path)) throw new Error("缺少接入原件：" + id);
  return verified(path, id);
}

// 归档按动作独立寻址，文件按内容共享。只从已经冻结的副本取字节，不再读取可变的源目录。
export async function saveArchive(grants: string, stage: string, archive: Archive, expected: string) {
  const dir = join(grants, "objects");
  await checkDirectory(dir, grants);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const manifest = JSON.stringify(archive);
  if (hash("sha256", manifest) !== expected) throw new Error("接入描述已变，请重新预览");
  for (const { path, sha256 } of archive.entries) {
    const dest = join(dir, sha256);
    if (await regularFile(dest)) await verified(dest, sha256);
    else await publishFile(dest, await verified(join(stage, path), sha256));
  }
  const dest = join(dir, expected);
  if (await regularFile(dest)) await verified(dest, expected);
  else await publishFile(dest, manifest);
}

function validPlan(plan: unknown, files: Set<string>): plan is ActionPlan {
  if (!object(plan) || !object(plan.settings) || typeof plan.settings.version !== "string") return false;
  if ("path" in plan) {
    return typeof plan.path === "string" && files.has(plan.path) && typeof plan.at === "string"
      && (plan.member === undefined || typeof plan.member === "string");
  }
  return typeof plan.file === "string" && object(plan.request) && Array.isArray(plan.request.tasks)
    && Array.isArray(plan.children) && plan.children.every(pair => Array.isArray(pair)
      && pair.length === 2 && typeof pair[0] === "string" && validPlan(pair[1], files));
}

// 先验证受信 grant 指向的描述，再逐件核对字节。只在全新的私有目录重建副本；
// 不执行归档目录内的代码，也不从原安装位置补缺或跟随存档里的外部路径。
export async function restoreArchive(grants: string, stage: string, id: string, revision: string, version: string) {
  const dir = join(grants, "objects");
  await checkDirectory(dir, grants);
  const archive: unknown = JSON.parse((await readObject(dir, id)).toString("utf8"));
  if (!object(archive) || archive.format !== 1 || archive.revision !== revision
    || !Array.isArray(archive.entries) || !Array.isArray(archive.junctions)) throw new Error("接入原件与绑定不符");
  const files = new Set<string>();
  for (const entry of archive.entries) {
    if (!object(entry) || typeof entry.path !== "string" || typeof entry.sha256 !== "string"
      || typeof entry.mode !== "number" || !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777) {
      throw new Error("接入文件描述无效");
    }
    const path = resolve(stage, entry.path);
    const parts = entry.path.split(sep);
    if (relative(stage, path) !== entry.path || !/^\d+$/.test(parts[0]) || parts.length < 2
      || /[:\0]/.test(entry.path) || parts.some(part => part.toLowerCase() === "node_modules")) {
      throw new Error("接入文件路径无效");
    }
    const data = await readObject(dir, entry.sha256);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data, { mode: entry.mode, flag: "wx" });
    files.add(entry.path);
  }
  for (const edge of archive.junctions) {
    if (!object(edge) || typeof edge.path !== "string" || typeof edge.target !== "string"
      || !/^\d+$/.test(edge.target)) throw new Error("接入依赖描述无效");
    const [root, modules, ...parts] = edge.path.split(sep);
    if (!/^\d+$/.test(root) || modules !== "node_modules" || !files.has(join(edge.target, "package.json"))) {
      throw new Error("接入依赖路径无效");
    }
    const name = packageName(parts.join("/"), "接入依赖");
    const dest = join(stage, root, modules, name);
    await mkdir(dirname(dest), { recursive: true });
    await symlink(join(stage, edge.target), dest, "junction");
  }
  if (!validPlan(archive.plan, files) || archive.plan.settings.version !== version) throw new Error("接入动作描述无效");
  return activateProject(stage, archive.plan, revision);
}
