import { appendFile } from "node:fs/promises";

// 在服务工作目录记录实际采集的轮次，标准输出只传候选数据。
await appendFile("samples.log", process.argv[2] + "\n");
console.log(JSON.stringify([
  { id: "A", stability: 9, speed: 5 },
  { id: "B", stability: 6, speed: 8 },
]));
