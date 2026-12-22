function riffType(bytes: Buffer) {
  if (bytes.length < 20 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.readUInt32LE(4) !== bytes.length - 8) return;
  const format = bytes.toString("latin1", 8, 12);
  if (format === "WAVE" && bytes.length >= 44) return "audio/wav";
  if (format === "WEBP" && ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("latin1", 12, 16))) return "image/webp";
}

function isPng(bytes: Buffer) {
  return bytes.length >= 45 && bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
    && bytes.toString("latin1", 12, 16) === "IHDR"
    && bytes.subarray(-8, -4).toString("latin1") === "IEND";
}

function isJpeg(bytes: Buffer) {
  return bytes.length >= 12 && bytes.readUInt16BE(0) === 0xffd8 && bytes[2] === 0xff
    && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
}

// 只根据文件内容选择传输元数据。无法识别的文件仍按二进制原样存储。
export function mediaType(bytes: Buffer) {
  if (isPng(bytes)) return "image/png";
  if (isJpeg(bytes)) return "image/jpeg";
  if (bytes.toString("latin1", 0, 5) === "%PDF-") return "application/pdf";
  if (bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "fLaC") return "audio/flac";
  return riffType(bytes) ?? "application/octet-stream";
}
