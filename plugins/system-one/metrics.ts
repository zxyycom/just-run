import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { systemOneSettings } from "./settings.ts";
import type { Observer } from "./src/action.ts";

function settings() {
  const { metricsDb, metricsDisabled } = systemOneSettings(["metricsDb", "metricsDisabled"]);
  return { database: metricsDb?.trim() || null, disabled: metricsDisabled === "1" };
}

// 与 Metrics 的本机路径约束一致，但查询与选择观察目标时不访问文件系统。
function validDatabase(file: string | null): file is string {
  return file !== null && !file.includes("\0")
    && (process.platform === "win32" ? /^[a-z]:[\\/]/i.test(file) : isAbsolute(file));
}

export function location() {
  const { database, disabled } = settings();
  return { database, table: "system_one_requests", enabled: !disabled && validDatabase(database) };
}

// 源码入口和 JR 独立制品同在项目根目录，资源使用相同的相对路径。
function statements() {
  return {
    schema: readFileSync(new URL("./resources/sql/system-one-requests.sql", import.meta.url), "utf8"),
    insert: readFileSync(new URL("./resources/sql/insert-request.sql", import.meta.url), "utf8"),
  };
}

let sql: ReturnType<typeof statements> | undefined;

// 停记优先。项目的显式回调替代本机记录，两个目标不会互为重试路径。
export function observer(custom?: Observer): Observer | undefined {
  const { database, disabled } = settings();
  if (disabled) return;
  if (custom) return custom;
  if (!validDatabase(database)) return;
  return async attempt => {
    const { writeMetrics } = await import("@just-run/metrics");
    writeMetrics({ file: database, timeoutMs: 200 }, db => {
      sql ??= statements();
      db.exec(sql.schema);
      const { usage, timing, questionTypes, mediaTypes, requestBytes, responseBytes, ...fields } = attempt;
      const result = db.prepare(sql.insert).run({
        requestId: randomUUID(),
        ...fields,
        questionTypes: JSON.stringify(questionTypes),
        mediaTypes: JSON.stringify(mediaTypes),
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        costUsd: usage?.costUsd ?? null,
        requestBytes: requestBytes ?? null,
        responseBytes: responseBytes ?? null,
        ...timing,
      });
      if (result.changes !== 1) throw new Error("统计未写入一行");
    });
  };
}
