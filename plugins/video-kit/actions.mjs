import { pythonAction } from "./python.mjs";

const entry = new URL("./video.py", import.meta.url);
const tool = (action, wrap) => pythonAction({ kit: "video", entry, action, wrap });

export const clip = tool("clip");
export const frames = tool("frames");
export const scan = tool("scan");
