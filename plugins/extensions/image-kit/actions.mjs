import { readFileSync } from "node:fs";
import { createSettings } from "@just-run/settings";
import options from "./options.json" with { type: "json" };
import { pythonAction } from "./python.mjs";

const entry = new URL("./main.py", import.meta.url);
const declaration = options.settings;

function openSettings() {
  const settings = createSettings(declaration);
  return async fields => (await settings.resolve(fields)).values;
}

function boardFields({ output, preset, presets }) {
  if (output?.quality !== undefined) return [];
  // 只判断是否有更高层给出质量，不在这里重复 board.py 的预设合并和预算计算。
  const file = new URL("./presets.json", import.meta.url);
  const { default_preset: base, presets: builtins } = JSON.parse(readFileSync(file, "utf8"));
  const names = [base].concat(preset ?? []);
  const selected = name => Object.hasOwn(builtins, name) ? builtins[name] : presets?.[name];
  return names.some(name => selected(name)?.output?.quality !== undefined) ? [] : ["quality"];
}

function tool(op) {
  return pythonAction({
    kit: "image", entry, op, openSettings, pythonEnv: declaration.env.python,
    packetFields: op === "board" ? boardFields : undefined,
    wrap: run => async (input, ctx) => {
      if (op === "board" && Object.hasOwn(input, "request")) {
        // 动作文件由 Python 按自己的路径和 YAML 规则展开，再决定是否需要默认质量。
        return run(input, ctx, ["quality"]);
      }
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
