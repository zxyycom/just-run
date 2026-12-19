import { createResources, createRuntime } from "@just-run/runtime";
import { createLifecycle } from "@just-run/runtime/lifecycle";

const resources = createResources({ memory: 3 });
const app = createLifecycle({
  cache: {
    uses: { memory: 2 },
    create: () => new Map(),
    stop(cache) { cache.clear(); },
  },
  jr: {
    dependsOn: ["cache"],
    create({ get }) {
      const cache = get("cache");
      return createRuntime({ resources, plugins: {
        count: {
          uses: { memory: 1 },
          default(text) {
            if (!cache.has(text)) cache.set(text, text.length);
            return cache.get(text);
          },
        },
      } });
    },
    stop: jr => jr.close(),
  },
}, { resources });
try {
  const view = await app.acquire("jr", { holder: "left" });
  console.log(await view.value.call("count", "hello"));
  await view.release();
} finally {
  await app.close();
}
