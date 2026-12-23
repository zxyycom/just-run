import { lstatSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, normalize } from "node:path";
import { DatabaseSync } from "node:sqlite";

function databaseFile(file: string) {
  const local = process.platform === "win32" ? /^[a-z]:[\\/]/i.test(file) : isAbsolute(file);
  if (!local || file.includes("\0")) throw new Error("统计库需要本机绝对路径");
  const path = normalize(file);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error("统计库需要独立的普通文件");
  return { path, exists: info !== undefined };
}

export function readMetrics<T>(file: string, read: (db: DatabaseSync) => T) {
  const target = databaseFile(file);
  if (!target.exists) return { available: false } as const;
  using db = new DatabaseSync(target.path, { readOnly: true });
  return { available: true, value: read(db) } as const;
}

export function writeMetrics(
  { file, timeoutMs }: { file: string; timeoutMs: number },
  write: (db: DatabaseSync) => undefined,
) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647) {
    throw new RangeError("统计库 timeoutMs 需要非负的 32 位有符号整数");
  }
  const { path, exists } = databaseFile(file);
  if (!exists) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  using db = new DatabaseSync(path, { timeout: timeoutMs });
  write(db);
}
