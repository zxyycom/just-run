// 源码直接运行此模块；单文件中 import.meta.filename 指向制品自身。
export const entry = import.meta.filename;

const worker = process.argv[3];
if (process.send && process.argv[2] === "--jr-worker" && (worker === "service" || worker === "service-idle")) {
  const { runServiceChild } = await import("../../../src/server.ts");
  const [, , , , config, name, version] = process.argv;
  await runServiceChild(config, name && version ? { entry: process.argv[1], name, version, onDemand: worker === "service-idle" } : undefined);
}
