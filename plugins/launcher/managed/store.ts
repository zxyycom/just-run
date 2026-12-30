import { open, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { checkDirectory } from "@just-run/paths";
import { readText } from "@just-run/paths/text";
import { object } from "@just-run/contracts/values";
import type { Catalog, Host, Pointer, State } from "./model.ts";

function named(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function record(value: unknown): value is Host {
  return object(value) && named(value.id) && named(value.version) && named(value.source)
    && named(value.integrity) && named(value.digest) && named(value.lock)
    && named(value.root) && isAbsolute(value.root) && object(value.bins)
    && named(value.bins.jr) && isAbsolute(value.bins.jr)
    && named(value.bins["global-jr"]) && isAbsolute(value.bins["global-jr"]);
}

export async function readCatalog(dir: string): Promise<Catalog | undefined> {
  const file = join(dir, "catalog.json");
  const text = await readText(file);
  if (text === undefined) return;
  const data: unknown = parse(text, file);
  if (!object(data) || !named(data.revision) || !Array.isArray(data.hosts) || !data.hosts.length
    || !data.hosts.every(record) || new Set(data.hosts.map(host => host.id)).size !== data.hosts.length) {
    throw new Error(file + "：安装集合无效，请核对部署和受信记录");
  }
  return { revision: data.revision, hosts: data.hosts };
}

function parse(text: string, file: string): unknown {
  try { return JSON.parse(text); }
  catch { throw new Error(file + "：受管记录损坏，请用 jr-admin status 核查"); }
}

// 首装中断后只允许补发同一目标的集合。普通读取仍然拒绝不完整的部署。
export async function initialPointer(dir: string, id: string): Promise<Pointer | undefined> {
  const file = join(dir, "default.json");
  const text = await readText(file);
  if (text === undefined) return;
  const data = parse(text, file);
  if (!object(data) || data.id !== id || !named(data.revision) || Object.keys(data).length !== 2) {
    throw new Error(file + "：残留引用与首次加入的目标不符，请核查现场");
  }
  return { id, revision: data.revision };
}

export async function readPointer(dir: string, catalog: Catalog | undefined): Promise<Pointer | undefined> {
  const file = join(dir, "default.json");
  const text = await readText(file);
  if (!catalog && text === undefined) return;
  const data = text && parse(text, file);
  if (!catalog || !object(data) || !named(data.revision) || !named(data.id)
    || data.previous !== undefined && !named(data.previous)
    || !catalog.hosts.some(host => host.id === data.id)) {
    throw new Error(file + "：默认引用缺失或与集合不符，请用 jr-admin status 核查");
  }
  const { id, revision, previous } = data;
  return { id, revision, ...(previous ? { previous } : {}) };
}

export async function readOptionalState(dir: string): Promise<State | undefined> {
  const catalog = await readCatalog(dir);
  const pointer = await readPointer(dir, catalog);
  if (catalog && pointer) return { catalog, pointer };
}

export async function readState(dir: string): Promise<State> {
  const state = await readOptionalState(dir);
  if (!state) {
    throw new Error(dir + "：尚未指定默认安装。请先用 jr-admin prepare 准备受信包，"
      + "再用 jr-admin add <安装身份> --initial 首次加入。详见 jr-admin --help");
  }
  return state;
}

export async function withDeploymentLock<T>(dir: string, run: () => Promise<T>): Promise<T> {
  await checkDirectory(dir, dir);
  const { lockStore } = await import("@just-run/paths/lock");
  const lock = await lockStore(join(dir, "catalog.json"));
  try {
    return await run();
  } finally {
    await lock.unlock();
  }
}

async function publish(dir: string, file: string, value: Pointer | Catalog) {
  const { replace } = await import("@just-run/paths/text");
  await replace(join(dir, file), JSON.stringify(value, null, 2) + "\n");
  if (process.platform !== "win32") {
    await using directory = await open(dir, "r");
    await directory.sync();
  }
}

export function writePointer(dir: string, pointer: Pointer) {
  return publish(dir, "default.json", pointer);
}

// 首次加入最后才公开安装集合。双文件不全时分派拒绝启动，管理入口仍能诊断。
export async function publishCatalog(dir: string, catalog: Catalog, first?: Pointer) {
  if (first) await writePointer(dir, first);
  try {
    await publish(dir, "catalog.json", catalog);
  } catch (error) {
    if (first && !await readCatalog(dir) && await readText(join(dir, "default.json")) === JSON.stringify(first, null, 2) + "\n") {
      await unlink(join(dir, "default.json"));
    }
    throw error;
  }
}
