import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { systemOneSettings, type SystemOneSettings } from "./settings.ts";
import type { Observer } from "./src/action.ts";

// 与 Metrics 的本机路径约束一致，但查询与选择观察目标时不打开数据库。
function validDatabase(file: string | null): file is string {
  return file !== null && !file.includes("\0")
    && (process.platform === "win32" ? /^[a-z]:[\\/]/i.test(file) : isAbsolute(file));
}

export async function location() {
  const { metricsDb, metricsDisabled } = await systemOneSettings().read("metricsDb", "metricsDisabled");
  const database = metricsDb?.trim() || null;
  return { database, table: "system_one_requests", enabled: metricsDisabled !== "1" && validDatabase(database) };
}

// 源码入口和 JR 独立制品同在项目根目录，资源使用相同的相对路径。
function statements() {
  return {
    schema: readFileSync(new URL("./resources/sql/system-one-requests.sql", import.meta.url), "utf8"),
    insert: readFileSync(new URL("./resources/sql/insert-request.sql", import.meta.url), "utf8"),
  };
}

let sql: ReturnType<typeof statements> | undefined;

// 只有实际尝试发送后才选统计目标。停记优先，显式回调与本机记录不互为重试路径。
export function observer(settings: SystemOneSettings, custom?: Observer): Observer {
  return async attempt => {
    if ((await settings.read("metricsDisabled")).metricsDisabled === "1") return;
    if (custom) return custom(attempt);
    const database = (await settings.read("metricsDb")).metricsDb?.trim() || null;
    if (!validDatabase(database)) return;
    const { writeMetrics } = await import("@just-run/metrics");
    writeMetrics({ file: database, timeoutMs: 200 }, db => {
      sql ??= statements();
      // 先取写锁再查列，避免两个首次写入者同时补列。失败时短连接关闭，整笔回滚。
      db.exec("BEGIN IMMEDIATE");
      const columns = new Set(db.prepare("PRAGMA table_info(system_one_requests)").all().map(column => column.name));
      if (columns.size) {
        // 只追加可空列，既不回填旧行，也不为新增 CHECK 扫描历史记录。
        if (!columns.has("attempt_id")) db.exec("ALTER TABLE system_one_requests ADD COLUMN attempt_id TEXT");
        if (!columns.has("text_bytes")) db.exec("ALTER TABLE system_one_requests ADD COLUMN text_bytes INTEGER");
        if (!columns.has("attachment_bytes")) db.exec("ALTER TABLE system_one_requests ADD COLUMN attachment_bytes INTEGER");
      }
      db.exec(sql.schema);
      const {
        attemptId, usage, timing, questionTypes, mediaTypes, textBytes, attachmentBytes, requestBytes, responseBytes, ...fields
      } = attempt;
      const result = db.prepare(sql.insert).run({
        requestId: randomUUID(),
        attemptId: attemptId ?? null,
        ...fields,
        questionTypes: JSON.stringify(questionTypes),
        mediaTypes: JSON.stringify(mediaTypes),
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        costUsd: usage?.costUsd ?? null,
        textBytes: textBytes ?? null,
        attachmentBytes: attachmentBytes ?? null,
        requestBytes: requestBytes ?? null,
        responseBytes: responseBytes ?? null,
        ...timing,
      });
      if (result.changes !== 1) throw new Error("统计未写入一行");
      db.exec("COMMIT");
    });
  };
}
