# 本机统计短连接

`@just-run/metrics` 是使用 Node.js 24.18+ 内置 SQLite 的进程内库。调用方选择文件、表、等待时间、记录字段和故障提示。停记或没有配置文件位置时，直接跳过写入。

```js
import { readMetrics, writeMetrics } from "@just-run/metrics";

export function record(file, elapsedMs) {
  writeMetrics({ file, timeoutMs: 200 }, db => {
    db.exec("CREATE TABLE IF NOT EXISTS demo_times (elapsed_ms INTEGER NOT NULL)");
    db.prepare("INSERT INTO demo_times VALUES (?)").run(elapsedMs);
  });
}

export function count(file) {
  return readMetrics(file, db => db.prepare("SELECT count(*) AS n FROM demo_times").get().n);
}
```

- `file` 指向受信本机目录中的绝对路径。已有目标须为独立普通文件。父目录和挂载由宿主控制；文件检查不防御其他进程同时替换路径。
- 回调同步执行，返回或抛错时关闭连接。不要在里面等待异步工作，或把连接、语句、游标带出回调。
- `readMetrics` 只读，文件不存在返回 `{available: false}`，不建目录。存在时返回 `{available: true, value}`。未建表如何处理由调用方决定；打开或查询失败会抛错。
- `writeMetrics` 首次写入时创建目录和文件。`timeoutMs` 是 SQLite 等锁预算，零表示不等。需要多条语句原子提交时由回调管理事务。库不重试；将统计错误与已完成的业务分开处理。

## 从源码交付

在 JR 根目录按锁恢复开发依赖，运行 `node --test tests/integrations/metrics.test.ts` 验证连接契约。运行 `bun run pack:metrics` 在 `packages/metrics/dist/` 生成本地压缩包；在消费项目中用 `pnpm add <压缩包路径>` 安装。运行时只需要 Node.js。
