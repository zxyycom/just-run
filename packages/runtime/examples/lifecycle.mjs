import { createRuntime } from "@just-run/runtime";
import { createLifecycle } from "@just-run/runtime/lifecycle";

const app = createLifecycle({
  count: { create: () => text => text.length },
  jr: {
    dependsOn: ["count"],
    create: ({ get }) => createRuntime({ plugins: { count: get("count") } }),
    stop: jr => jr.close(),
  },
});
try {
  const view = await app.acquire("jr", { holder: "left" });
  console.log(await view.value.call("count", "hello"));
  await view.release();
} finally {
  await app.close();
}
