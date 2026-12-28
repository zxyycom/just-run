// 源码直接运行此模块；单文件中 import.meta.filename 指向制品自身。
export const entry = import.meta.filename;

// 具名服务沿用 <实例名> <全局版本>，锁中的版本只标识部署来源。
function launchOptions(entry: string, onDemand: boolean, args: string[]) {
  if (!onDemand && !args.length) return {};
  const [name, version] = args;
  if (args.length !== 2 || !name || !version) throw new Error("服务启动需要实例名和全局版本");
  if (name !== "--jr-runtime") return { instance: { entry, name, version, onDemand } };
  if (onDemand) throw new Error("按需启动需要具名服务");
  return { inherited: version };
}

const [, entryPath, mode, worker, config, ...args] = process.argv;
if (process.send && mode === "--jr-worker" && (worker === "service" || worker === "service-idle")) {
  if (!config) throw new Error("服务启动需要配置路径");
  const { instance, inherited } = launchOptions(entryPath, worker === "service-idle", args);
  const { currentRuntime, withRuntime } = await import("@just-run/sources/release");
  await withRuntime(currentRuntime(inherited), async () => {
    const { runServiceChild } = await import("./server.ts");
    await runServiceChild(config, instance);
  });
}
