import { hash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { link, lstat, mkdir, open, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { object } from "./model.ts";
import { admissionVersion, changes, complete, prepareSnapshot, replay, type Snapshot } from "./store-snapshot.ts";

export { prepareSnapshot };

// 以规范路径命名本机互斥端点。进程意外退出时，Windows 管道和 Linux 抽象套接字随之释放。
export async function lockStore(file: string) {
  await mkdir(dirname(file), { recursive: true });
  const path = join(await realpath(dirname(file)), basename(file));
  const identity = hash("sha256", process.platform === "win32" ? path.toLowerCase() : path);
  const address = process.platform === "win32" ? "\\\\.\\pipe\\just-run-" + identity
    : process.platform === "linux" ? "\0just-run-" + identity : path + ".lock";
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", cause => reject(new Error(path + "：无法独占状态文件，请检查是否已有调度器", { cause })));
    server.listen({ path: address, exclusive: true }, resolve);
  });
  const unlock = () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return { path, unlock };
}

const fresh = { flag: "wx", mode: 0o600, flush: true };
const maxJournalBytes = 8 * 1024 * 1024;

async function replace(path: string, content: string, create: boolean) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, content, fresh);
    const stamp = await lstat(tmp, { bigint: true });
    // 首次发布不能用先查再 rename：写临时文件期间主路径仍可能被占用。
    if (create) {
      await link(tmp, path);
      await unlink(tmp).catch(() => {});
    } else await rename(tmp, path);
    return stamp;
  } catch (cause) {
    await unlink(tmp).catch(() => {});
    throw cause;
  }
}

type Head = { base: string; count: number; bytes: number; digest: string };
type Journal = Head & { path: string; stamp: BigIntStats; last: Snapshot };
class IncompatibleJournal extends Error {}

function checkJournalVersion(checkpoint: Snapshot, version: unknown) {
  if (version !== checkpoint.admissionVersion) throw new IncompatibleJournal("调度增量与检查点准入版本不一致");
}

// 文件名就是提交点：刷盘后同目录改名，一次原子操作同时发布长度和摘要。
// 进程中断若留下旧名，只能读旧名指定的前缀，不能从正文猜测提交位置。
function filename(head: Head) {
  return [head.base, head.count, head.bytes, head.digest, "jsonl"].join(".");
}

function checkFile(actual: BigIntStats, expected: BigIntStats) {
  if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino
    || actual.size !== expected.size || actual.mtimeNs !== expected.mtimeNs) {
    throw new Error("状态文件已被替换或修改，请核对磁盘和写入方");
  }
}

async function files(directory: string) {
  return readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
}

// 恢复、追加、合并必须认定同一份唯一的提交文件。
function unique(names: string[], id: string) {
  const found = names.filter(name => name.startsWith(id + "."));
  if (found.length !== 1) throw new Error("增量文件缺失或同一检查点存在多个提交位置");
  return found[0];
}

// 换代先把旧文件标成“将由哪份主文件接替”，再原子发布主文件。
// 在两步之间中断，旧主文件仍按原代号读取；发布之后才能认定旧代可清理。
const handoff = /\.to-([a-f0-9]{64})$/;

function readHead(directory: string, name: string): Head {
  const source = name.replace(handoff, "");
  const [id, countText, sizeText, digestText] = source.split(".");
  const head = { base: join(directory, id), count: Number(countText), bytes: Number(sizeText), digest: digestText };
  if (!/^[a-f0-9-]{36}$/.test(id) || !/^[a-f0-9]{64}$/.test(head.digest)
    || basename(filename(head)) !== source || !Number.isSafeInteger(head.bytes) || head.bytes < 0 || head.bytes > maxJournalBytes
    || !Number.isSafeInteger(head.count) || head.count < 0) throw new Error("增量提交位置无效");
  return head;
}

async function prefix(path: string, length: number) {
  const bytes = Buffer.alloc(length);
  const file = await open(path, "r");
  try {
    for (let i = 0; i < bytes.length;) {
      const { bytesRead } = await file.read(bytes, i, bytes.length - i, i);
      if (!bytesRead) throw new Error("已提交增量被截断");
      i += bytesRead;
    }
  } finally {
    await file.close();
  }
  return bytes;
}

// 仅非调度数据兼容没有交接标记的旧式合并。
async function merged(path: string, head: Head, checksum: unknown) {
  const bytes = await prefix(path, head.bytes);
  if (!bytes.length || bytes.at(-1) !== 10) return false;
  const line = bytes.subarray(bytes.lastIndexOf(10, bytes.length - 2) + 1, -1);
  if (hash("sha256", line) !== head.digest) return false;
  const entry: unknown = JSON.parse(line.toString());
  return object(entry) && entry.admissionVersion === undefined && entry.sequence === head.count && entry.checksum === checksum;
}

// 主文件指向唯一一代。旧读者不能把运行中的检查点误当成最新的 v1 快照。
async function recover(directory: string, names: string[], value: Record<string, unknown>) {
  const { jrJournal, data, checksum } = value;
  if (typeof jrJournal !== "string" || !/^[a-f0-9-]{36}$/.test(jrJournal) || !object(data)) {
    throw new Error("增量检查点格式错误");
  }
  let last = prepareSnapshot(data);
  if (checksum !== last.checksum) throw new Error("检查点摘要错误");
  const name = unique(names, jrJournal);
  const head = readHead(directory, name);
  const path = join(directory, name);
  const stamp = await lstat(path, { bigint: true });
  if (!stamp.isFile() || stamp.size < head.bytes) throw new Error("已提交增量被截断");
  const bytes = await prefix(path, head.bytes);
  let digest = hash("sha256", jrJournal + checksum);
  const entries: Record<string, unknown>[] = [];
  for (let start = 0; start < bytes.length;) {
    const end = bytes.indexOf(10, start);
    if (end < 0) throw new Error("已提交增量缺少行尾");
    const line = bytes.subarray(start, end);
    const entry: unknown = JSON.parse(line.toString());
    if (!object(entry) || entry.sequence !== entries.length + 1 || entry.previous !== digest) {
      throw new Error("增量缺失、重复或前序摘要不符");
    }
    // 每段只解析一次最终正文；不能让后续增量掩盖中途混入的旧调度协议。
    checkJournalVersion(last, entry.admissionVersion);
    entries.push(entry);
    digest = hash("sha256", line);
    start = end + 1;
  }
  if (head.count !== entries.length || head.digest !== digest) throw new Error("增量提交数或摘要不符");
  for (const entry of entries) last = replay(last, entry);
  // 空增量的检查点已经验过。其余只拼接一次，校验和交付必须使用同一份正文。
  let restored: unknown = data;
  if (entries.length) {
    const body = last.rows.join("");
    if (last.checksum !== hash("sha256", body)) throw new Error("增量恢复结果摘要错误");
    restored = JSON.parse(body);
    if (!object(restored)) throw new Error("增量恢复结果需要对象");
    // 增量头和检查点相符，还须确认实际交付给宿主的正文没有切换协议。
    checkJournalVersion(last, admissionVersion(restored));
  }
  return {
    journal: { ...head, path, stamp, last } satisfies Journal,
    saved: { format: 1, data: restored, checksum: last.checksum },
  };
}

async function append(head: Journal, next: Snapshot) {
  checkJournalVersion(head.last, next.admissionVersion);
  const path = head.path;
  const sequence = head.count + 1;
  const line = JSON.stringify({ sequence, previous: head.digest, admissionVersion: next.admissionVersion,
    checksum: next.checksum, parts: changes(head.last, next) });
  if (head.bytes + Buffer.byteLength(line) + 1 > maxJournalBytes) return;
  const bytes = Buffer.from(line + "\n");
  const digest = hash("sha256", bytes.subarray(0, -1));
  const pending = { base: head.base, count: sequence, bytes: head.bytes + bytes.length, digest };
  // r+ 不会重建丢失的文件。Windows 纯追加句柄不能截短未提交尾部，按已提交字节定位。
  const file = await open(path, "r+");
  try {
    checkFile(await file.stat({ bigint: true }), head.stamp);
    if (head.stamp.size > head.bytes) await file.truncate(head.bytes);
    for (let i = 0; i < bytes.length;) {
      const { bytesWritten } = await file.write(bytes, i, bytes.length - i, head.bytes + i);
      if (!bytesWritten) throw new Error("增量写入未推进");
      i += bytesWritten;
    }
    await file.sync();
  } finally {
    await file.close();
  }
  const stamp = await lstat(path, { bigint: true });
  if (stamp.ino !== head.stamp.ino || stamp.size !== BigInt(pending.bytes)) throw new Error("增量写入不完整");
  const target = filename(pending);
  await rename(path, target);
  return { ...pending, path: target, stamp, last: next };
}

export async function openStore(file: string, { checkpointEvery = 128 } = {}) {
  if (!Number.isSafeInteger(checkpointEvery) || checkpointEvery < 1) throw new Error("checkpointEvery 需要正整数");
  const { path, unlock } = await lockStore(file);
  const directory = path + ".journal";
  let saved: unknown;
  let stamp: BigIntStats | undefined;
  let journal: Journal | undefined;
  const obsolete = new Map<string, BigIntStats>();
  try {
    const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (content !== undefined) {
      stamp = await lstat(path, { bigint: true });
      saved = JSON.parse(content);
      if (object(saved) && (saved.format === 1 || saved.format === 2) && object(saved.data)) {
        const names = await files(directory);
        const recovered = saved.format === 2 ? await recover(directory, names, saved) : undefined;
        journal = recovered?.journal;
        const scheduled = admissionVersion(saved.data) !== undefined;
        for (const name of names) {
          const target = join(directory, name);
          if (target === journal?.path) continue;
          const head = readHead(directory, name);
          const info = await lstat(target, { bigint: true });
          if (!info.isFile()) throw new Error("增量提交位置不是普通文件");
          const destination = handoff.exec(name)?.[1];
          // 新代空文件可能已创建但尚未发布；非空旧代须有明确交接证据，不能按时间猜。
          const staged = !destination && !head.count && !head.bytes && info.size === 0n;
          // 带准入版本的调度器换代必有交接标记。仅核对末条会让夹带旧记录的整段被误删。
          if (scheduled && !staged && !destination) throw new IncompatibleJournal("调度增量缺少换代交接标记");
          const covered = destination ? destination === hash("sha256", content)
            : saved.format === 1 && !staged && await merged(target, head, saved.checksum);
          if (!staged && !covered) throw new Error("主文件与已提交增量不匹配，请核对是否单独回退了主文件");
          obsolete.set(name, info);
        }
        if (recovered) saved = recovered.saved;
      }
    } else if ((await files(directory)).length) throw new Error("状态主文件丢失，不能用初始配置覆盖增量");
  } catch (cause) {
    await unlock();
    const reason = cause instanceof IncompatibleJournal ? cause.message : "请检查文件内容和权限";
    throw new Error(path + "：状态读取失败，" + reason, { cause });
  }

  let closed = false;
  let tail = Promise.resolve();

  async function publish(content: string, active?: Journal) {
    // 读取、校验或启动失败不能改变现场。确认进行下一次换代时再清理旧残留。
    for (const [name, info] of obsolete) {
      const target = join(directory, name);
      checkFile(await lstat(target, { bigint: true }), info);
      await unlink(target);
    }
    obsolete.clear();
    const previous = journal;
    let retiring: string | undefined;
    if (previous) {
      checkFile(await lstat(previous.path, { bigint: true }), previous.stamp);
      retiring = filename(previous) + ".to-" + hash("sha256", content);
      if (previous.path !== retiring) await rename(previous.path, retiring);
    }
    stamp = await replace(path, content, !stamp);
    journal = active;
    if (retiring && previous) {
      // 主文件已提交。清理失败不能把成功变成拒绝，更不能回删刚发布的新代。
      const name = basename(retiring);
      await unlink(retiring).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") obsolete.set(name, previous.stamp);
      });
    }
  }

  async function checkpoint(next: Snapshot) {
    const id = randomUUID();
    const head = { base: join(directory, id), count: 0, bytes: 0, digest: hash("sha256", id + next.checksum) };
    const target = filename(head);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(target, "", fresh);
    try {
      const active = { ...head, path: target, stamp: await lstat(target, { bigint: true }), last: next };
      const content = '{"format":2,"jrJournal":"' + id + '","data":' + next.rows.join("") + ',"checksum":"' + next.checksum + '"}';
      await publish(content, active);
    } catch (cause) {
      await unlink(target).catch(() => {});
      throw cause;
    }
  }

  // 前一次失败时，排队和后续的写入也一并拒绝。只在提交成功后切换内存中的基准。
  function enqueue(write: () => Promise<void>, snapshot = false) {
    if (closed) return Promise.reject(new Error(path + "：状态文件已关闭"));
    tail = tail.then(async () => {
      try {
        // 只有增量依赖原文件，普通 JSON 写入无需解释快照协议。
        if (snapshot || journal) {
          if (stamp) checkFile(await lstat(path, { bigint: true }), stamp);
          const names = await files(directory);
          const current = journal && basename(journal.path);
          if (journal && unique(names, basename(journal.base)) !== current) {
            throw new Error("增量提交位置已被替换");
          }
          if (names.some(name => name !== current && !obsolete.has(name))) {
            throw new Error("增量目录出现未核对的提交文件");
          }
        }
        await write();
      } catch (cause) {
        throw new Error(path + "：状态保存失败，已停止后续写入", { cause });
      }
    });
    return tail;
  }
  function saveJson(content: string) {
    return enqueue(() => publish(content));
  }
  function saveSnapshot(next: Snapshot, { checkpoint: full = false } = {}) {
    return enqueue(async () => {
      if (full || checkpointEvery === 1) return publish(complete(next));
      const updated = journal && journal.count + 1 < checkpointEvery ? await append(journal, next) : undefined;
      if (updated) journal = updated;
      else await checkpoint(next);
    }, true);
  }
  return {
    saved,
    save: (value: unknown) => saveJson(JSON.stringify(value)),
    saveJson, saveSnapshot,
    async close({ checkpoint = true } = {}) {
      if (closed) return;
      const finish = checkpoint ? enqueue(async () => {
        if (journal) await publish(complete(journal.last));
      }) : tail;
      closed = true;
      try {
        await finish;
      } finally {
        await unlock();
      }
    },
  };
}
