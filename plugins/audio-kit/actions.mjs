import { pythonAction } from "./python.mjs";

const entry = new URL("./audio.py", import.meta.url);
const tool = (action, wrap) => pythonAction({ kit: "audio", entry, action, wrap });

export const clip = tool("clip");
export const tracks = tool("tracks");
export const measure = tool("measure", run => async (input, ctx) => {
  if (input.contact && Object.keys(input.contact).some(key => key.startsWith("$"))) {
    input = { ...input, contact: await ctx.call(input.contact) };
  }
  return run(input, ctx);
});

export const measureDocument = measure.document;
