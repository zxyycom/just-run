import { createSettings } from "@just-run/settings";
import options from "./options.json" with { type: "json" };
import { pythonAction } from "./python.mjs";

const entry = new URL("./video.py", import.meta.url);
const declaration = options.settings;
const settings = async fields => (await createSettings(declaration).resolve(fields)).values;
const tool = (action, wrap) => pythonAction({ kit: "video", entry, action, wrap, settings, pythonEnv: declaration.env.python });

export const clip = tool("clip");
export const frames = tool("frames");
export const scan = tool("scan");
