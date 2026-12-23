import { appendFileSync } from "node:fs";

export default function count(text) {
  appendFileSync(new URL("calls", import.meta.url), text + ";");
  return text.length;
}

export const next = text => 100 + count(text);
export const echo = input => input.from ?? input.literal;
