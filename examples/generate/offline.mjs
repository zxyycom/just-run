import { hash } from "node:crypto";

// 只生成一份文本文件，供离线核对命令、回执和按摘要取件。
/** @satisfies {import("../../plugins/generate/provider.ts").Provider} */
const provider = {
  async profiles() {
    return [{ name: "demo", models: ["echo"] }];
  },
  async open(profile, model) {
    if (profile !== "demo" || model !== "echo") throw new Error("请选择 demo / echo");
    return {
      version: hash("sha256", "demo/echo/v1"),
      dependencies: [],
      async plan({ prompt }) {
        if (typeof prompt !== "string" || !prompt.trim()) throw new Error("需要 prompt");
        return {
          expected: 1,
          preview: {},
          async submit(_ctx, order, save) {
            order.state = "unknown";
            await save();
            const data = Buffer.from(prompt);
            return [{ ref: hash("sha256", data), async read() { return { data, extension: "txt" }; } }];
          },
        };
      },
      async query() {
        throw new Error("离线示例只提供同步结果");
      },
    };
  },
};

export default provider;
