import { counts } from "./counts.mjs";

export function key(id) {
  counts.eagleKey++;
  return id;
}

export default function read(id) {
  counts.read++;
  return `eagle/${id}`;
}
