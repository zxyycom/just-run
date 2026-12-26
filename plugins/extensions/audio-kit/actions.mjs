import { createSettings } from "@just-run/settings";
import options from "./options.json" with { type: "json" };
import { pythonAction } from "./python.mjs";

const entry = new URL("./audio.py", import.meta.url);
const declaration = options.settings;
const settings = async fields => (await createSettings(declaration).resolve(fields)).values;
const tool = (action, wrap) => pythonAction({ kit: "audio", entry, action, wrap, settings, pythonEnv: declaration.env.python });

export const clip = tool("clip");
export const tracks = tool("tracks");
export const measure = tool("measure", run => async (input, ctx) => {
  if (input.contact && Object.keys(input.contact).some(key => key.startsWith("$"))) {
    input = { ...input, contact: await ctx.call(input.contact) };
  }
  return run(input, ctx);
});
