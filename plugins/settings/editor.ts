import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { accessSync, constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { create, discardDraft, read } from "./files.ts";

// 只接受进程选择的单个可执行文件。不要把设置、映射的环境或命令参数当作脚本。
function executable() {
  const editor = process.env.VISUAL || process.env.EDITOR;
  if (editor && isAbsolute(editor)) return editor;
  if (editor && /^[\w.+-]+$/.test(editor)) {
    const name = process.platform === "win32" && !/\.exe$/i.test(editor) ? editor + ".exe" : editor;
    for (const dir of process.env.PATH?.split(delimiter) ?? []) {
      if (!isAbsolute(dir)) continue;
      const candidate = join(dir, name);
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        continue;
      }
    }
  }
  throw Error("请用 VISUAL 或 EDITOR 指定编辑器的可执行文件，不带参数");
}

async function runEditor(editor: string, draft: string, file: string) {
  const terminal = process.stderr.isTTY ? process.stderr : "ignore";
  let child;
  try {
    child = spawn(editor, [draft], {
      stdio: ["inherit", terminal, terminal],
      shell: false,
    });
    await once(child, "close");
  } catch {
    throw Error(file + "：无法启动编辑器，请检查 VISUAL 或 EDITOR 和可执行权限");
  }
  if (child.exitCode !== 0) throw Error(file + "：编辑器取消或退出失败，未保存");
}

export async function editDraft(file: string, text: string) {
  const editor = executable();
  const draft = file + "." + randomUUID() + ".yaml";
  create(draft, text);
  try {
    await runEditor(editor, draft, file);
    return read(draft);
  } finally {
    discardDraft(draft);
  }
}
