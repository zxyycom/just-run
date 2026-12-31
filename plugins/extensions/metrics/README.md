# 本机统计短连接

`@just-run/metrics` 为 Node.js 24.18+ 应用打开短时 SQLite 连接。应用决定是否记录、写到哪里、用哪张表以及如何报告故障；开启记录后才调用 `writeMetrics`。

可按[公开 Node 包取件指南](https://github.com/zxyycom/just-run/blob/main/docs/composition/node-modules.md)从提供 Metrics 的 JR 发行版安装原包。按所选发行的提交查看对应说明；Metrics 单独定版，无需构建 JR。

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
- `writeMetrics` 打开可写连接，目标缺失时创建目录和文件。`timeoutMs` 是 SQLite 等锁预算，取 0 至 2147483647 的整数毫秒，零表示不等。回调负责事务；打开或写入失败会抛错，由应用处理，不重试已经完成的业务。

## 从源码交付

在 JR 根目录按锁恢复开发依赖，运行 `node --test tests/integrations/metrics.test.ts` 验证连接契约。

- **打包**：运行 `bun run pack:metrics` 在 `plugins/extensions/metrics/dist/` 生成本地压缩包，也可追加输出目录。
- **使用**：消费项目用 `pnpm add <压缩包路径>` 安装。制品包含 JavaScript 和类型声明，运行时只需要 Node.js。
- **开发**：源码工作区链接直接指向 TypeScript 入口。
