import { counts } from "./counts.mjs";

export function key(source) {
  counts.uploadKey++;
  return source;
}

export default function upload(source) {
  counts.upload++;
  return `offline://image-host-a/${source}`;
}
