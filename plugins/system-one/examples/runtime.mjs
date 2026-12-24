// Node.js 24.18+，需 @just-run/runtime 和以 system-one 为依赖别名的受信项目。
// 在消费项目中运行 node runtime.mjs jr.yaml，或在插件目录运行 node examples/runtime.mjs examples/review/jr.yaml。
import { openProject } from "@just-run/runtime/project";

// 将连续到达的文字作为一个可迭代对象传入。只检查请求，不取模型答案。
export async function* checkDeliveries(manifest, texts) {
  const request = {
    format: "vercel",
    model: "google/gemini-decision-2",
    questions: { arrived: { boolean: "包裹已送达吗？" } },
  };

  const jr = await openProject(manifest);
  try {
    for await (const input of texts) {
      if (typeof input !== "string") throw new TypeError("每份材料须为文字，不能传入 JR 动作");
      yield await jr.call("system-one.check", { ...request, input });
    }
  } finally {
    await jr.close();
  }
}

if (import.meta.main) {
  const [manifest, ...extra] = process.argv.slice(2);
  if (!manifest || extra.length) {
    console.error("用法：node runtime.mjs <消费项目的 jr.yaml>");
    process.exitCode = 2;
  } else {
    const texts = ["包裹已签收。", "包裹正在转运，尚未送达。"];
    try {
      for await (const result of checkDeliveries(manifest, texts)) {
        console.log(JSON.stringify(result));
      }
    } catch (error) {
      console.error("离线检查失败（" + (error.stage ?? "打开或关闭项目") + "），请核对清单、依赖和动作绑定");
      process.exitCode = 1;
    }
  }
}
