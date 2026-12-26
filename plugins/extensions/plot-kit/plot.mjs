import { createSettings } from "@just-run/settings";
import options from "./options.json" with { type: "json" };
import { pythonAction } from "./python.mjs";

const declaration = options.settings;

export default pythonAction({
  kit: "plot", entry: new URL("./plot.py", import.meta.url),
  settings: async fields => (await createSettings(declaration).resolve(fields)).values, pythonEnv: declaration.env.python,
  prepareDocument,
  wrap: render => async ({ source, ...options }, ctx) => {
    if (source === undefined) return render(options, ctx);
    const data = await ctx.call(source);
    try {
      return { ...await render({ ...options, data }, ctx), data };
    } catch (err) {
      if (ctx?.signal?.aborted) throw err;
      return { status: "partial", data, error: err.message };
    }
  },
});

// 和 Python 文件入口一样，回执只重放 resolved，不重新获取 source。
function prepareDocument({ baseDir, ...doc }) {
  const data = "resolved" in doc && "result" in doc ? doc.resolved : doc;
  if (!data || typeof data !== "object" || Array.isArray(data) || "baseDir" in data) {
    throw new Error("plot: 回执需要不含 baseDir 的 resolved 参数对象");
  }
  if ("source" in data || "request" in data) throw new Error("plot: 请求文件只接受 data 或 panels，source 和 request 仅用于直接动作");
  return { ...data, baseDir };
}
