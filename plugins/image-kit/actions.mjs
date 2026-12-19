import { execFile } from "node:child_process";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./main.py", import.meta.url));

async function run(op, input, ctx) {
  // 仅解析 JR 声明的 /images 槽位。文件内的业务数据不执行动作。
  const slot = input.images;
  if (op !== "locate" && op !== "revisit" && slot && typeof slot === "object" && !Array.isArray(slot)) {
    const source = Object.hasOwn(slot, "images") ? slot : await ctx.call(slot);
    const { images, receiptFile, warnings } = source ?? {};
    input = { ...input, images: Array.isArray(source) ? source : { images, receiptFile, warnings } };
  }
  const python = process.env.IMAGE_KIT_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const stdin = input.request === "-" ? await text(process.stdin) : undefined;
  const request = JSON.stringify({ op, input, stdin });
  return new Promise((resolve, reject) => {
    const child = execFile(python, ["-B", "-X", "utf8", entry], {
      windowsHide: true, signal: ctx?.signal, maxBuffer: 16 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) {
        const reason = err.code === "ENOENT"
          ? "找不到 Python 解释器，请配置 IMAGE_KIT_PYTHON"
          : stderr.trim() || err.message;
        reject(new Error(`image ${op}: ${reason}`, { cause: err }));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(`image ${op}: Python 未返回合法 JSON`));
      }
    });
    child.stdin.on("error", err => {
      if (err.code !== "EPIPE") reject(new Error(`image ${op}: 无法写入 Python 请求`, { cause: err }));
    });
    child.stdin.end(request);
  });
}

export const board = (input, ctx) => run("board", input, ctx);
export const locate = (input, ctx) => run("locate", input, ctx);
export const revisit = (input, ctx) => run("revisit", input, ctx);
export const measure = (input, ctx) => run("measure", input, ctx);
export const annotate = (input, ctx) => run("annotate", input, ctx);
export const compare = (input, ctx) => run("compare", input, ctx);
export const duplicates = (input, ctx) => run("duplicates", input, ctx);
export const flow = (input, ctx) => run("flow", input, ctx);
