// 源码直接运行此模块；单文件中 import.meta.filename 指向制品自身。
export const entry = import.meta.filename;

if (process.send && process.argv[2] === "--jr-worker" && process.argv[3] === "service") {
  const { runServiceChild } = await import("../../../src/server.ts");
  await runServiceChild(process.argv[4]);
}
