import { extname, isAbsolute, normalize, sep } from "node:path";
import type { Request } from "./questions.ts";

const types = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".wav", "audio/wav"],
  [".mp4", "video/mp4"],
  [".pdf", "application/pdf"],
]);

export function checkRelative(name: string) {
  if (!name || isAbsolute(name) || name === ".." || name.startsWith(".." + sep)) {
    throw new Error("附件越出素材目录");
  }
}

export function materials(request: Pick<Request, "input">) {
  const parts = typeof request.input === "string" ? [request.input] : request.input;
  return parts.map(part => {
    if (typeof part === "string") return part;
    const { file } = part;
    if (isAbsolute(file) || file.includes(":") || file.includes("\0")) throw new Error("附件必须使用相对路径");
    checkRelative(normalize(file));
    const mediaType = types.get(extname(file).toLowerCase());
    if (!mediaType) throw new Error("附件格式应为 PNG、JPEG、WAV、MP4 或 PDF");
    return { ...part, mediaType };
  });
}
