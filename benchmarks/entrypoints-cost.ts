// node benchmarks/entrypoints-cost.ts；只记录工作量，不用私有调用次数判定业务正确性。
import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProject } from "../packages/runtime/project.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-entry-cost-"));
process.env.JR_HOME = join(lab.path, "home");
const file = join(lab.path, "jr.yaml");
await writeFile(join(lab.path, "echo.mjs"), "export default value => value;");
const session = new Session();
session.connect();
try {
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  for (const managed of [false, true]) {
    await writeFile(file, JSON.stringify({
      limits: managed ? { cpu: 1 } : undefined,
      plugins: { echo: { module: "./echo.mjs", uses: managed ? { cpu: 1 } : undefined } },
    }));
    const jr = await openProject(file);
    try {
      for (const calls of [1, 100]) {
        for (let i = 0; i < calls; i++) assert.equal(await jr.call("echo", i), i);
        // 每次采样后 V8 重置计数。首次包含打开项目，第二组只计后续调用。
        const { result } = await session.post("Profiler.takePreciseCoverage");
        function count(file: string, name: string) {
          const source = result.find(script => script.url.endsWith("/" + file));
          return source?.functions.find(fn => fn.functionName === name)?.ranges[0].count ?? 0;
        }
        console.log(JSON.stringify({
          managed, calls, environments: count("plugins/project/loader.ts", "projectExecution"),
          declarations: count("plugins/dsl/index.ts", "expandManifest"),
          reads: count("plugins/project/config.ts", "readDocument"),
          schedulers: count("packages/runtime/scheduling/scheduler.ts", "createScheduler"),
          connections: count("packages/runtime/service.ts", "connectService"),
        }));
      }
    } finally {
      await jr.close();
    }
  }
} finally {
  session.disconnect();
}
