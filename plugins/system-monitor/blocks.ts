import { lstat, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export class MonitorStoreError extends Error {}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const block = /^(.{36})-(\d{8})\.jsonl\.gz(\.tmp|\.evict\.tmp)?$/;
const gapLimit = 512;
type Gap = { session: string; first: number; last: number };
type Chunk = { path: string; session: string; index: number; size: number; mtimeMs: number };

function isGap(value: unknown): value is Gap {
  if (!value || typeof value !== "object" || !("session" in value) || !("first" in value) || !("last" in value)) return false;
  const { session, first, last } = value;
  return Object.keys(value).length === 3 && typeof session === "string" && uuid.test(session)
    && typeof first === "number" && Number.isInteger(first) && first >= 0
    && typeof last === "number" && Number.isInteger(last) && first <= last && last <= 99_999_999;
}

async function readGaps(path: string) {
  const invalid = new MonitorStoreError("监控缺口 .gaps.json 无效，请核对后再记录");
  let gaps: unknown;
  try {
    gaps = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw invalid;
    throw error;
  }
  if (!Array.isArray(gaps) || gaps.length > gapLimit || !gaps.every(isGap)) throw invalid;
  return gaps;
}

async function inventory(root: string, rotate: boolean) {
  const chunks: Chunk[] = [];
  const evicting: Chunk[] = [];
  const temporary: string[] = [];
  let used = 0, hasGaps = false;
  const invalid = new MonitorStoreError("监控需要仅存采样块的专用目录");
  for (const name of await readdir(root)) {
    if (name === ".recording") continue;
    const path = join(root, name);
    const file = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!file) continue; // 读目录后，接收方可能已经清收。
    if (!file.isFile()) throw invalid;
    if (rotate && name === ".gaps.json") {
      if (file.size > 64 * 1024) throw invalid;
      hasGaps = true;
      continue;
    }
    if (rotate && name === ".gaps.json.tmp") {
      temporary.push(path);
      continue;
    }
    const match = block.exec(name);
    if (!match || !uuid.test(match[1])) throw invalid;
    const chunk = { path, session: match[1], index: Number(match[2]), size: file.size, mtimeMs: file.mtimeMs };
    if (match[3] === ".evict.tmp") {
      if (!rotate) throw invalid;
      evicting.push(chunk);
    } else if (rotate && match[3]) temporary.push(path);
    else {
      used += file.size;
      if (rotate) chunks.push(chunk);
    }
  }
  return { used, chunks, evicting, temporary, hasGaps };
}

export async function openBlocks(root: string, session: string, limit: number, rotate: boolean) {
  const initial = await inventory(root, rotate);
  const remaining = limit - initial.used;
  if (!rotate) {
    if (remaining <= 0) throw new MonitorStoreError("监控目录已达容量上限，请先收取已封存的数据");
    return { remaining };
  }

  const path = join(root, ".gaps.json");
  const gaps: Gap[] = initial.hasGaps ? await readGaps(path) : [];
  // 持有目录独占权。未发布的写入不算封块；回收中断则从文件名重放。
  for (const tmp of initial.temporary) await unlink(tmp);
  for (const chunk of initial.evicting) await finishEviction(chunk);

  async function finishEviction(chunk: Chunk) {
    const { session, index } = chunk;
    if (!gaps.some(g => g.session === session && g.first <= index && index <= g.last)) {
      const tail = gaps.at(-1);
      if (tail?.session === session && tail.last + 1 === index) tail.last = index;
      else if (tail?.session === session && tail.first - 1 === index) tail.first = index;
      else gaps.push({ session, first: index, last: index });
      if (gaps.length > gapLimit) gaps.shift();
      await writeFile(path + ".tmp", JSON.stringify(gaps), { flag: "wx", mode: 0o600, flush: true });
      await rename(path + ".tmp", path);
    }
    await unlink(chunk.path);
  }

  // 平时只扣余量；触顶才复查实占，把外部确认清收释放的空间算回来。
  async function reclaim(bytes: number) {
    if (bytes > limit) throw new MonitorStoreError("监控单块超过目录容量上限");
    const { used, chunks } = await inventory(root, true);
    let free = limit - used;
    if (free >= bytes) return free;
    chunks.sort((a, b) => {
      if (a.session === session && b.session === session) return a.index - b.index;
      if (a.session === session) return 1;
      if (b.session === session) return -1;
      return a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path);
    });
    for (const chunk of chunks) {
      // 改名和接收方删除竞争同一封块。只有改名成功的一方才有权记缺口。
      const tmp = chunk.path + ".evict.tmp";
      const claimed = await rename(chunk.path, tmp).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return false;
      });
      if (claimed) await finishEviction({ ...chunk, path: tmp });
      free += chunk.size;
      if (free >= bytes) break;
    }
    return free;
  }
  return { remaining, reclaim };
}
