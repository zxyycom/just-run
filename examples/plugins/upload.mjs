import { counts } from "./counts.mjs";

export function key(source) {
  counts.uploadKey++;
  if (typeof source !== "string") throw new Error("模拟上传需要素材，不能直接上传占位对象");
  return source;
}

export default function upload(source) {
  counts.upload++;
  return `offline://image-host-a/${source}`;
}
