import { once } from "node:events";
import { parentPort, workerData } from "node:worker_threads";
import { observer } from "../metrics.ts";
import { systemOneSettings } from "../settings.ts";
import decide from "../src/action.ts";
import { examples } from "../src/discovery.ts";

// DatabaseSync 会阻塞本线程。用独立线程在同一发送边界等待，再同时写库。
const port = parentPort;
if (!port) throw new Error("此写入端只在隔离测试的工作线程中使用");
const settings = systemOneSettings();
await decide({ ...examples.boolean, attemptId: workerData, details: true }, async () => {
  port.postMessage("ready");
  await once(port, "message");
  return { answers: { arrived: { type: "boolean", probability: 1 } } };
}, undefined, observer(settings), settings);
