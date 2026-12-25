import { filetypemime } from "magic-bytes.js";

export const mediaHeadBytes = 16;
export const mediaTailBytes = 8;

// 仅使用原有识别规则所需的头尾字节，避免为大文件重新读入整件。
export function mediaTypeParts(head: Buffer, tail: Buffer, size: number) {
  const types = filetypemime(head.subarray(0, 12));
  if (types.includes("image/png") && size >= 45 && head.toString("latin1", 12, 16) === "IHDR"
      && tail.subarray(-8, -4).toString("latin1") === "IEND") return "image/png";
  if (types.includes("image/jpeg") && size >= 12 && tail.readUInt16BE(tail.length - 2) === 0xffd9) return "image/jpeg";
  if (types.includes("application/pdf") && head[4] === 0x2d) return "application/pdf";
  if (types.includes("audio/flac") && size >= 12) return "audio/flac";
  if (size >= 20 && head.readUInt32LE(4) === size - 8) {
    if (types.includes("audio/x-wav") && size >= 44) return "audio/wav";
    if (types.includes("image/webp") && ["VP8 ", "VP8L", "VP8X"].includes(head.toString("latin1", 12, 16))) return "image/webp";
  }
  return "application/octet-stream";
}

export function mediaType(bytes: Buffer) {
  return mediaTypeParts(bytes.subarray(0, mediaHeadBytes), bytes.subarray(-mediaTailBytes), bytes.length);
}
