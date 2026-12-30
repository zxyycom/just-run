import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { findManifest, home as defaultHome, localManifest } from "@just-run/sources/project";
import { object } from "@just-run/contracts/values";
import { readRevision } from "@just-run/paths/isolation";
import { bindings, homeImpact } from "./impact.ts";
import type { Call, State } from "./model.ts";
import { createSelector } from "./select.ts";
import type { Snapshot } from "./snapshot.ts";

// 不用此检查选版。没有直接要求时不去读上级工作区或锁（它们可能不可读）。
async function mayUseLock(file: string) {
  const raw = await readFile(file, "utf8");
  let data: unknown;
  try { data = JSON.parse(raw); }
  catch { return false; }
  if (!object(data)) return false;
  return [data.dependencies, data.devDependencies].some(group => object(group) && Object.hasOwn(group, "just-run"));
}

async function projectInputs(snapshot: Snapshot, cwd: string) {
  const real = await snapshot.canonical(cwd);
  if (!real || !await snapshot.directory(real)) throw new Error(cwd + "：请指定存在的项目目录");
  const locate = async () => findManifest(real);
  const file = await snapshot.watch("project:" + cwd, locate);
  if (!file) return;
  const root = await snapshot.canonical(dirname(file));
  if (!root) throw new Error(file + "：找不到项目根，请重新预检");
  await snapshot.directory(root);
  await snapshot.file(join(root, "jr.yaml"));
  await snapshot.file(join(root, "jr.lock"));
  const pkg = join(root, "package.json");
  if (await snapshot.file(pkg) && await mayUseLock(pkg)) {
    // 只收集可改变锁归属的文件和成员名单；pnpm 负责解释工作区、声明与锁。
    let workspace = false;
    for (let dir = root; ; dir = dirname(dir)) {
      await snapshot.file(join(dir, "package.json"));
      if (!workspace && await snapshot.file(join(dir, "pnpm-workspace.yaml"))) {
        workspace = true;
        await snapshot.members(dir);
        await snapshot.file(join(dir, "pnpm-lock.yaml"));
      }
      if (dir === dirname(dir)) break;
    }
    await snapshot.members(root);
    await snapshot.file(join(root, "pnpm-lock.yaml"));
  }
  return file;
}

async function prediction(select: ReturnType<typeof createSelector>, state: State | undefined, call: Call) {
  if (!state) return;
  try {
    const choice = await select(state, call);
    return { status: "selected" as const, ...choice };
  } catch (error) {
    return { status: "conflict" as const, reason: error instanceof Error ? error.message : "无法确定宿主" };
  }
}

function version(result: Awaited<ReturnType<typeof prediction>>) {
  if (result?.status === "selected") return result.host.version;
}

export async function inspect(
  snapshot: Snapshot, dir: string, current: State | undefined, next: State, projects: string[], homes: string[],
) {
  const select = createSelector(dir);
  const homesToCheck = [...new Set(homes.map(path => resolve(path)))];
  for (const home of homesToCheck) {
    await snapshot.watch("revision:" + home, () => readRevision(home));
    await snapshot.canonical(home);
  }
  const projectReports = [];
  for (const path of projects) {
    const cwd = resolve(path);
    const file = await projectInputs(snapshot, cwd);
    // 只有最近项目恰为某个 Home 时，换 Home 才会改变项目选版。
    const scopes = new Map<string | undefined, string[]>();
    for (const home of homesToCheck.length ? homesToCheck : [defaultHome()]) {
      const manifest = file ? await localManifest(file, home) : undefined;
      const group = scopes.get(manifest);
      if (group) group.push(home);
      else scopes.set(manifest, [home]);
    }
    for (const [manifest, group] of scopes) {
      const call: Call = { bin: "jr", home: group[0], cwd };
      const before = await prediction(select, current, call);
      const after = await prediction(select, next, call);
      const status = after?.status !== "selected" ? "conflict"
        : before?.status !== "selected" || before.host.id !== after.host.id ? "changed" : "unchanged";
      const providers = manifest ? await bindings(snapshot, manifest, version(before), version(after)) : undefined;
      projectReports.push({ cwd, homes: group, manifest, status, before, after, providers, commands: manifest ? "project" : "global" });
    }
  }
  const environments = [];
  for (const home of homesToCheck) {
    const call: Call = { bin: "global-jr", home, cwd: dir };
    const before = current && await select(current, call);
    const after = await select(next, call);
    const impact = await homeImpact(snapshot, dir, home, before, after);
    environments.push({ home, before, after, ...impact });
  }
  return {
    projects: projectReports, homes: environments, removed: [],
    unassessed: ["未指定的项目和 Home（同一部署共用默认值）", "PATH、外部脚本、动态调用和在途进程"],
  };
}
