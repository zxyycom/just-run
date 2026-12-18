import { parentPort } from "node:worker_threads";

export function sum(buffer: ArrayBufferLike) {
  const bytes = new Uint8Array(buffer);
  let result = 0;
  for (let i = 0; i < bytes.length; i++) result += bytes[i];
  return result;
}

if (parentPort) {
  const port = parentPort;
  port.on("message", buffer => port.postMessage(sum(buffer)));
  port.postMessage("ready");
}
