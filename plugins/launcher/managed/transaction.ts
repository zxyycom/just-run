import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { regularFile } from "@just-run/paths";
import { checkRevision, pendingFile, readRevision, revisionFile } from "@just-run/paths/isolation";
import {
  directoryIdentity, finishIntroduction, image, introduce, publishText, sameImage, stage, syncDirectory,
  withdraw, withScopeLocks, type Image, type LockScope,
} from "@just-run/paths/transaction";
import { fingerprint, type Pointer } from "./model.ts";

// 调用方持有 catalog.json 锁。隔离提供者必须在调用 run 前排除旧客户端、外部读写和挂载别名，
// 并保证中断期间仍不可绕行。它是受信宿主能力，不能从请求参数、权限位或参与者锁推断。
export type Isolation = <T>(dir: string, scope: LockScope, run: () => Promise<T>) => Promise<T>;
export type SwitchPlan = {
  scope: LockScope;
  files: { file: string; next: { text: string; mode: number } | null }[];
  target?: string;
  // 上层重算授权、受信集合、提供方、实例启动与兼容条件，阻断时抛错。
  evidence: string;
};

type Edit = { file: string; before: Image | null; after: Image | null; restore: Image | null };
type Directory = Awaited<ReturnType<typeof directoryIdentity>>;
type Journal = {
  dir: string; id: string; token: string; scope: LockScope; directories: [string, Directory][];
  revisions: [string, Image | null][]; edits: Edit[];
};
type Outcome = { status: "committed" | "restored"; images: (Image | null)[] };
const uuid = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;
const digest = /^[\da-f]{64}$/;
const location = (dir: string, id: string) => join(dir, ".jr-switch-" + id);
const encode = (text: string) => Buffer.from(text).toString("base64");
const decode = (item: Image) => Buffer.from(item.body, "base64").toString("utf8");
const roots = (dir: string, scope: LockScope) => [dir, ...scope.homes];
const marker = (journal: Journal) => JSON.stringify({ dir: journal.dir, id: journal.id, digest: fingerprint(journal) });

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function parse(text: string, file: string): unknown {
  try { return JSON.parse(text); }
  catch { throw new Error(file + "：切换记录损坏，请保留现场"); }
}

function allowed(scope: LockScope, file: string) {
  return scope.homes.some(home => file === join(home, "jr.yaml") || file === join(home, "jr.lock")
    || /^[\w][\w.+-]*$/.test(basename(file)) && join(home, "bin", basename(file)) === file);
}

function pointer(item: Image | null): Pointer {
  const data = item && parse(decode(item), "default.json");
  if (!object(data) || typeof data.id !== "string" || !data.id || typeof data.revision !== "string" || !data.revision) {
    throw new Error("default.json：无法确认原默认引用");
  }
  return { id: data.id, revision: data.revision };
}

function reference(id: string, previous: string) {
  return JSON.stringify({ revision: randomUUID(), id, previous }, null, 2) + "\n";
}

async function directories(dir: string, scope: LockScope, files: string[]) {
  const paths = new Set([...roots(dir, scope), ...files.map(dirname)]);
  const result: [string, Directory][] = [];
  for (const path of paths) {
    const entry = await directoryIdentity(path);
    if (result.length && entry.device !== result[0][1].device) throw new Error(path + "：不能跨设备提交");
    result.push([path, entry]);
  }
  return result;
}

async function checkDirectories(journal: Journal) {
  const actual = await directories(journal.dir, journal.scope, journal.edits.map(edit => edit.file));
  if (fingerprint(actual) !== fingerprint(journal.directories)) throw new Error("切换目录已被替换，请保留现场");
}

async function snapshot(dir: string, plan: SwitchPlan) {
  const { scope, files, evidence, target } = structuredClone(plan);
  const paths = files.map(item => item.file);
  if (!evidence || !paths.length || new Set(paths).size !== paths.length
    || new Set(roots(dir, scope)).size !== scope.homes.length + 1 || paths.some(file => !allowed(scope, file))) {
    throw new Error("缺少授权依据、重复或越界的切换项；单指针请另行切换");
  }
  const revisions: [string, Image | null][] = [];
  const dirs = await directories(dir, scope, paths);
  for (const base of roots(dir, scope)) {
    const revision = await readRevision(base);
    const current = await image(join(base, revisionFile));
    if ((current ? decode(current) : "") !== revision) throw new Error(base + "：切换修订变化");
    revisions.push([base, current]);
  }
  const changes: (SwitchPlan["files"][number] & { before: Image | null })[] = [];
  const originals = [];
  for (const { file, next } of files) {
    const before = await image(file);
    originals.push({ file, before });
    if (before && encode(decode(before)) !== before.body) throw new Error(file + "：原件不是有效的 UTF-8 文本");
    if (next && (!Number.isInteger(next.mode) || next.mode < 0 || next.mode > 0o777
      || next.mode & 0o022 || !(next.mode & 0o400))) throw new Error(file + "：目标权限不安全");
    if (next ? before && before.mode === next.mode && before.body === encode(next.text) : !before) continue;
    changes.push({ file, before, next });
  }
  const file = join(dir, "default.json");
  const current = await image(file);
  if (target !== undefined && (!target || !current)) throw new Error("需要当前默认引用和有效目标身份");
  const selection = target && current && pointer(current).id !== target ? { file, before: current, target } : undefined;
  if (selection && !changes.length) throw new Error("只有默认值变化，请用单指针切换");
  for (const change of originals) {
    if (!sameImage(await image(change.file), change.before)) throw new Error(change.file + "：预检期间发生变化");
  }
  if (!sameImage(await image(file), current)
    || fingerprint(dirs) !== fingerprint(await directories(dir, scope, paths))) throw new Error("预检期间部署变化");
  for (const [base, rev] of revisions) await checkRevision(base, rev ? decode(rev) : "");
  const token = fingerprint({ dirs, revisions, scope, files, evidence, target, originals, current });
  return { token, dirs, revisions, scope, changes, selection };
}

export async function previewTransaction(dir: string, plan: SwitchPlan) {
  const { token, changes, selection } = await snapshot(dir, plan);
  return { token, writes: [...changes.map(change => change.file), ...(selection ? [selection.file] : [])] };
}

async function prepare(dir: string, state: Awaited<ReturnType<typeof snapshot>>) {
  const { token, dirs, revisions, scope, changes, selection } = state;
  const id = randomUUID();
  const root = location(dir, id);
  await mkdir(root, { mode: 0o700 });
  await syncDirectory(dir);
  const edits: Edit[] = [];
  for (const { file, before, next } of changes) {
    const after = next && await stage(join(root, "new-" + edits.length), { body: encode(next.text), mode: next.mode });
    edits.push({ file, before, after, restore: before });
  }
  if (selection) {
    const { file, before, target } = selection;
    const previous = pointer(before).id;
    const after = await stage(join(root, "new-" + edits.length), { body: encode(reference(target, previous)), mode: before.mode });
    const restore = await stage(join(root, "pointer"), { body: encode(reference(previous, target)), mode: before.mode });
    edits.push({ file, before, after, restore });
  }
  const parents = new Set([...roots(dir, scope), ...edits.map(item => dirname(item.file))]);
  const journal: Journal = { dir, id, token, scope, directories: dirs.filter(([path]) => parents.has(path)), revisions, edits };
  for (const i of revisions.keys()) await publishText(join(root, "marker-" + i), marker(journal));
  await publishText(join(root, "plan"), JSON.stringify({ journal, digest: fingerprint(journal) }));
  return journal;
}

async function readRecord(file: string, links = 1n) {
  const info = await regularFile(file);
  if (!info) return;
  if (info.nlink !== links || Number(info.uid) !== process.getuid?.() || info.mode & 0o077n) throw new Error(file + "：切换记录不受保护");
  return readFile(file, "utf8");
}

function validImage(value: unknown): value is Image | null {
  return value === null || object(value) && typeof value.body === "string" && typeof value.identity === "string"
    && typeof value.mode === "number" && typeof value.change === "string";
}

async function load(dir: string, id: string) {
  if (!uuid.test(id)) throw new Error("切换操作号无效");
  const root = location(dir, id);
  await directoryIdentity(root);
  if ((await lstat(root)).mode & 0o077) throw new Error(root + "：切换目录权限不安全");
  const file = join(root, "plan");
  const raw = parse(await readRecord(file) ?? "", file);
  const data = object(raw) && raw.journal;
  if (!object(raw) || !object(data) || data.dir !== dir || data.id !== id || fingerprint(data) !== raw.digest
    || typeof data.token !== "string" || !digest.test(data.token) || !object(data.scope)
    || !Array.isArray(data.scope.homes) || !Array.isArray(data.directories) || !Array.isArray(data.revisions)
    || !Array.isArray(data.edits) || !data.edits.length || !data.edits.every(item => object(item)
      && typeof item.file === "string" && validImage(item.before) && validImage(item.after) && validImage(item.restore))) {
    throw new Error(file + "：无法核对切换记录，请保留现场");
  }
  const journal = data as Journal;
  const { scope, edits, revisions } = journal;
  if (edits.some(({ file }, i) => !allowed(scope, file) && (i !== edits.length - 1 || file !== join(dir, "default.json")))
    || !revisions.every(([base, rev]) => typeof base === "string" && validImage(rev))
    || fingerprint(revisions.map(([base]) => base)) !== fingerprint(roots(dir, scope))) throw new Error(file + "：切换范围损坏");
  return journal;
}

async function result(journal: Journal): Promise<Outcome | undefined> {
  const file = join(location(journal.dir, journal.id), "result");
  const text = await readRecord(file);
  if (text === undefined) return;
  const value = parse(text, file);
  if (!object(value) || (value.status !== "committed" && value.status !== "restored")
    || !Array.isArray(value.images) || value.images.length !== journal.edits.length || !value.images.every(validImage)
    || value.digest !== fingerprint([journal.id, value.status, value.images])) throw new Error(file + "：完成记录损坏");
  return { status: value.status, images: value.images };
}

function markerSource(journal: Journal, i: number) {
  return join(location(journal.dir, journal.id), "marker-" + i);
}

async function markers(journal: Journal) {
  const expected = marker(journal);
  const present = [];
  for (const [i, [base]] of journal.revisions.entries()) {
    const file = join(base, pendingFile);
    const current = await readRecord(file, 2n);
    if (current === undefined) continue;
    if (current !== expected || !sameImage(await image(file, true), await image(markerSource(journal, i), true))) {
      throw new Error(file + "：另一操作或标记已变化，请保留现场");
    }
    present.push(file);
  }
  return present;
}

async function mark(journal: Journal) {
  const present = new Set(await markers(journal));
  for (const [i, [base]] of journal.revisions.entries()) {
    const file = join(base, pendingFile);
    if (!present.has(file)) {
      await link(markerSource(journal, i), file);
      await syncDirectory(base);
    }
  }
  if ((await markers(journal)).length !== journal.revisions.length) throw new Error("未能隔离全部切换范围");
}

async function clear(journal: Journal) {
  for (const file of (await markers(journal)).reverse()) {
    if (await readRecord(file, 2n) !== marker(journal)) throw new Error(file + "：未完成标记变化");
    await unlink(file);
    await syncDirectory(dirname(file));
  }
}

async function verify(journal: Journal, images: (Image | null)[]) {
  await checkDirectories(journal);
  for (const [i, { file }] of journal.edits.entries()) {
    if (!sameImage(await image(file), images[i])) throw new Error(file + "：文件身份、权限或内容已变化");
  }
}

async function finish(journal: Journal, status: Outcome["status"], images: (Image | null)[]) {
  const { id, dir } = journal;
  await verify(journal, images);
  if ((await markers(journal)).length !== journal.revisions.length) throw new Error("切换标记不完整");
  for (const [base, before] of journal.revisions) {
    const file = join(base, revisionFile);
    const current = await image(file);
    if (current && decode(current) === id) continue;
    if (!sameImage(before, current)) throw new Error(file + "：修订被其他操作更改");
    await publishText(file, id);
  }
  await verify(journal, images);
  const receipt = { status, images, digest: fingerprint([id, status, images]) };
  await publishText(join(location(dir, id), "result"), JSON.stringify(receipt));
  await clear(journal);
  return { id, status };
}

async function apply(journal: Journal) {
  const { dir, id, edits } = journal;
  const root = location(dir, id);
  await mark(journal);
  await verify(journal, edits.map(item => item.before));
  await publishText(join(root, "active"), id);
  const images = [];
  for (const [i, edit] of edits.entries()) {
    const { before, after, file } = edit;
    if (before) await withdraw(file, join(root, "old-" + i), before);
    const current = after && await introduce(join(root, "new-" + i), file, after);
    if (!sameImage(await image(file), current)) throw new Error(file + "：写后复核失败");
    await publishText(join(root, "applied-" + i), fingerprint(current));
    images.push(current);
  }
  return finish(journal, "committed", images);
}

// 不靠进程内游标判断上一步是否生效。old 是实际撤出的原对象，new/undo 证明是否已发布或撤回。
// 目标缺失但没有暂存名或撤回凭据，不能把第三方删除当成本次撤销。
async function restoreEdit(root: string, edit: Edit, i: number) {
  const { before, after, restore, file } = edit;
  const old = join(root, "old-" + i);
  const staged = join(root, "new-" + i);
  const removed = join(root, "undo-" + i);
  const original = restore === before || sameImage(restore, before) ? old : join(root, "pointer");
  const applied = await readRecord(join(root, "applied-" + i));
  const restored = join(root, "restored-" + i);
  const done = await readRecord(restored);
  let current = await image(file, true);
  if (current?.change.endsWith(":2")) {
    if (after && sameImage(current, after, true)) await finishIntroduction(staged, file, after);
    else if (restore && sameImage(current, restore, true)) await finishIntroduction(original, file, restore);
    current = await image(file);
  }
  if (done) {
    if (done !== fingerprint(current)) throw new Error(file + "：恢复后的文件变化");
    return current;
  }
  const saved = await image(old);
  const undone = await image(removed);
  const pending = await image(staged);
  if (current && sameImage(current, before) && !saved && !applied && !undone) return current;
  if (current && sameImage(current, restore, true) && !await image(original) && (!after || undone || pending)) {
    await publishText(restored, fingerprint(current));
    return current;
  }
  if (before && !sameImage(before, saved, true)) throw new Error(file + "：原件缺失或变化");
  if (current) {
    if (!after || !sameImage(current, after, true) || applied && applied !== fingerprint(current)) {
      throw new Error(file + "：外部改动");
    }
    await withdraw(file, removed, current);
  } else if (after && !sameImage(undone, after, true) && !(sameImage(pending, after) && !applied)) {
    throw new Error(file + "：本次写入缺失");
  }
  let actual = null;
  if (restore) {
    const source = await image(original);
    if (!source || !sameImage(source, restore, true)) throw new Error(file + "：恢复原件不符");
    actual = await introduce(original, file, source);
  }
  await publishText(restored, fingerprint(actual));
  return actual;
}

async function resume(journal: Journal) {
  const { id, dir, edits } = journal;
  const root = location(dir, id);
  const receipt = await result(journal);
  const present = await markers(journal);
  if (receipt) {
    if (present.length) {
      await verify(journal, receipt.images);
      for (const [base] of journal.revisions) {
        const revision = await image(join(base, revisionFile));
        if (!revision || decode(revision) !== id) throw new Error(base + "：结果修订不符");
      }
      await syncDirectory(root);
      await clear(journal);
    }
    return { id, status: receipt.status };
  }
  const active = await readRecord(join(root, "active"));
  await checkDirectories(journal);
  if (!active) {
    if (!present.length) return { id, status: "prepared" as const };
    await mark(journal);
    return finish(journal, "restored", edits.map(edit => edit.before));
  }
  if (active !== id || present.length !== journal.revisions.length) throw new Error(id + "：未完成标记不完整");
  const images = new Array<Image | null>(edits.length);
  const conflicts = [];
  const restored = [];
  for (const [i, edit] of [...edits.entries()].reverse()) {
    try {
      images[i] = await restoreEdit(root, edit, i);
      restored.push(edit.file);
    } catch {
      conflicts.push(edit.file);
    }
  }
  if (conflicts.length) {
    throw new Error(id + "：已复原或未写入 " + restored.join("、") + "；待核对 " + conflicts.join("、")
      + "。请保留 " + root + " 和未完成标记，核对后从独立入口重试恢复");
  }
  return finish(journal, "restored", images);
}

async function protectedRun<T>(dir: string, scope: LockScope, isolate: Isolation | undefined, run: () => Promise<T>) {
  if (process.platform !== "linux" || !isolate) {
    throw new Error("无法隔离旧客户端、直连脚本或外部编辑，请停止多项变更并保留现场");
  }
  return isolate(dir, structuredClone(scope), () => withScopeLocks(scope, run));
}

export async function commitTransaction(
  dir: string, scope: LockScope, token: string, review: () => Promise<SwitchPlan>, isolate?: Isolation,
) {
  const selected = structuredClone(scope);
  return protectedRun(dir, selected, isolate, async () => {
    const state = await snapshot(dir, await review());
    if (fingerprint(state.scope) !== fingerprint(selected) || state.token !== token) {
      throw new Error("确认范围或现场已变化，请重新预检");
    }
    if (!state.changes.length) return { status: "unchanged" as const };
    for (const [base] of state.dirs) await syncDirectory(base);
    const journal = await prepare(dir, state);
    try {
      return await apply(journal);
    } catch (cause) {
      const recovered = await resume(journal);
      if (recovered.status === "committed") return recovered;
      throw new Error(journal.id + "：提交失败，未生效或已恢复，请重新预检", { cause });
    }
  });
}

// 仅从受信部署定位，不按 Home 标记给出的路径加载日志，不依赖集合、默认宿主或全局清单。
export async function transactionStatus(dir: string, id?: string) {
  const file = join(dir, pendingFile);
  const raw = await readRecord(file, 2n);
  const pending = raw === undefined ? undefined : parse(raw, file);
  if (raw !== undefined && (!object(pending) || typeof pending.id !== "string")) throw new Error(file + "：切换标记损坏");
  const selected = id ?? (object(pending) ? pending.id : undefined);
  if (typeof selected !== "string") return;
  const journal = await load(dir, selected);
  const receipt = await result(journal);
  const isolated = await markers(journal);
  const items = [];
  for (const [i, { file, before, after, restore }] of journal.edits.entries()) {
    let state = "conflict";
    try {
      const current = await image(file);
      if (receipt) state = sameImage(current, receipt.images[i]) ? receipt.status : "conflict";
      else if (sameImage(current, before)) state = "before";
      else if (sameImage(current, after, true)) state = "after";
      else if (sameImage(current, restore, true)) state = "restored";
      else if (!current) state = "missing";
    } catch { /* 非普通文件或不可读同样保留为冲突。 */ }
    items.push({ file, state });
  }
  return { id: selected, status: receipt?.status ?? (isolated.length ? "pending" : "prepared"), isolated, items };
}

export async function recoverTransaction(dir: string, id: string, isolate?: Isolation) {
  const journal = await load(dir, id);
  return protectedRun(dir, journal.scope, isolate, async () => {
    if (fingerprint(await load(dir, id)) !== fingerprint(journal)) throw new Error(id + "：恢复记录变化");
    return resume(journal);
  });
}

// 反向差异仍交上层复核提供方和授权，按普通 preview/commit 重新确认，不撤回安装集合。
export async function rollbackPlan(dir: string, id: string, evidence: string): Promise<SwitchPlan> {
  const journal = await load(dir, id);
  const receipt = await result(journal);
  if (receipt?.status !== "committed") throw new Error(id + "：缺少已提交的后态");
  for (const [base] of journal.revisions) await checkRevision(base, id);
  await verify(journal, receipt.images);
  const files = [];
  let target;
  for (const { file, before } of journal.edits) {
    if (file === join(dir, "default.json")) target = pointer(before).id;
    else files.push({ file, next: before && { text: decode(before), mode: before.mode } });
  }
  return { scope: journal.scope, files, target, evidence };
}
