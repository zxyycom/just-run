import { execFile } from "node:child_process";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./main.py", import.meta.url));

async function run(op, input, ctx) {
  // 只向 JR 交还已声明槽位中的原表达式，文件内的内容不作为动作执行。
  const slot = input.images;
  if (slot && typeof slot === "object" && !Array.isArray(slot)) {
    const result = Object.hasOwn(slot, "images") ? slot : await ctx.call(slot);
    const images = Array.isArray(result) ? result : {
      images: result?.images, receiptFile: result?.receiptFile, warnings: result?.warnings,
    };
    input = { ...input, images };
  }
  const python = process.env.IMAGE_KIT_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const stdin = input.request === "-" ? await text(process.stdin) : undefined;
  return new Promise((resolve, reject) => {
    const child = execFile(python, ["-B", "-X", "utf8", entry], {
      windowsHide: true, signal: ctx?.signal, maxBuffer: 16 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`image ${op}: ${stderr.trim() || err.message}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(`image ${op}: Python 未返回合法 JSON`));
      }
    });
    child.stdin.on("error", err => {
      if (err.code !== "EPIPE") reject(err);
    });
    child.stdin.end(JSON.stringify({ op, input, stdin }));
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
