import { filetypemime } from "magic-bytes.js";

// 类型同时用于远端元数据核对和本地确认键；文件头识别后还需排除明显截断的样本。
export function mediaType(bytes: Buffer) {
  const types = filetypemime(bytes.subarray(0, 12));
  if (types.includes("image/png") && bytes.length >= 45 && bytes.toString("latin1", 12, 16) === "IHDR"
      && bytes.subarray(-8, -4).toString("latin1") === "IEND") return "image/png";
  if (types.includes("image/jpeg") && bytes.length >= 12 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9) return "image/jpeg";
  if (types.includes("application/pdf") && bytes[4] === 0x2d) return "application/pdf";
  if (types.includes("audio/flac") && bytes.length >= 12) return "audio/flac";
  if (bytes.length >= 20 && bytes.readUInt32LE(4) === bytes.length - 8) {
    if (types.includes("audio/x-wav") && bytes.length >= 44) return "audio/wav";
    if (types.includes("image/webp") && ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("latin1", 12, 16))) return "image/webp";
  }
  return "application/octet-stream";
}
