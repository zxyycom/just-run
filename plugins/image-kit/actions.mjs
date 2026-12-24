import { createSettings } from "@just-run/settings";
import options from "./options.json" with { type: "json" };
import { pythonAction } from "./python.mjs";

const entry = new URL("./main.py", import.meta.url);
const declaration = options.settings;
const settings = () => createSettings(declaration).resolveSync().values;

function tool(op) {
  return pythonAction({
    kit: "image", entry, op, settings, pythonEnv: declaration.env.python,
    preparePacket: (packet, readSettings) => op === "board" ? { ...packet, quality: readSettings().quality } : packet,
    wrap: run => async (input, ctx) => {
      // 仅解析 JR 声明的 /images 槽位。文件内的业务数据不执行动作。
      const slot = input.images;
      if (op !== "locate" && op !== "revisit" && slot && typeof slot === "object" && !Array.isArray(slot)) {
        const source = Object.hasOwn(slot, "images") ? slot : await ctx.call(slot);
        const { images, receiptFile, warnings } = source ?? {};
        input = { ...input, images: Array.isArray(source) ? source : { images, receiptFile, warnings } };
      }
      return run(input, ctx);
    },
  });
}

export const board = tool("board");
export const locate = tool("locate");
export const revisit = tool("revisit");
export const measure = tool("measure");
export const annotate = tool("annotate");
export const compare = tool("compare");
export const duplicates = tool("duplicates");
export const flow = tool("flow");
