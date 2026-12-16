import { comfy, createGenerate } from "./index.ts";

// 只供回环试跑。发布测试版本时把端口固化到制品，不能从请求切换站点。
const port = Number(process.env.JR_GENERATE_PORT);
const root = process.env.JR_GENERATE_ROOT;
if (!Number.isInteger(port) || port < 1 || port > 65535 || !root) {
  throw new Error("需要回环端口 JR_GENERATE_PORT 与存储目录 JR_GENERATE_ROOT");
}
const { plugin } = createGenerate({
  origin: "http://127.0.0.1:" + port, root, version: "loopback-" + port,
  authorize: () => true, model: "fixture", maxMedia: 0,
  module: comfy(({ prompt }) => ({ "1": { inputs: { text: prompt } } })),
});

export default plugin.default;
export const { resume, cancel } = plugin;
