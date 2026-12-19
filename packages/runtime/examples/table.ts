import { createRuntime } from "@just-run/runtime";
import { createMemoryData } from "@just-run/runtime/data";
import { createLifecycle } from "@just-run/runtime/lifecycle";

const app = createLifecycle({
  table: { create: () => createMemoryData(), stop: table => table.close() },
});

try {
  const source = await app.acquire("table", { holder: "sensor" });
  const writer = source.value.bind(["create"]);
  source.defer(() => writer.close());
  const publish = createRuntime({ plugins: writer.plugins });
  source.defer(() => publish.close());
  await publish.call("create", { value: { rows: [3, 5] } });
  await source.release();

  // 数据由环境持有。采集器已退出，另一个使用方仍能借用已发布的修订。
  const stats = await app.acquire("table", { holder: "stats" });
  const reader = stats.value.bind(["acquire", "release"]);
  stats.defer(() => reader.close());
  const jr = createRuntime({ plugins: reader.plugins });
  stats.defer(() => jr.close());
  const ref = await jr.call("acquire", {});
  try {
    const view = reader.view(ref);
    const a = view.get("rows", 0);
    const b = view.get("rows", 1);
    if (typeof a !== "number" || typeof b !== "number") throw new Error("需要两条数值记录");
    console.log(a + b);
  } finally {
    await jr.call("release", ref);
  }
} finally {
  await app.close();
}
