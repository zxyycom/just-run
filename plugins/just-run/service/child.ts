// 源码直接运行此模块；单文件中 import.meta.filename 指向制品自身。
export const entry = import.meta.filename;

const [, entryPath, mode, worker, config, name, version] = process.argv;
if (process.send && mode === "--jr-worker" && (worker === "service" || worker === "service-idle")) {
  const onDemand = worker === "service-idle";
  const shared = onDemand || name !== undefined || version !== undefined;
  if (!config || (shared && (!name || !version))) {
    throw new Error("服务启动参数不完整，请核对实例名、全局版本和配置路径");
  }
  const { runServiceChild } = await import("../../../src/server.ts");
  await runServiceChild(config, name ? { entry: entryPath, name, version, onDemand } : undefined);
}
