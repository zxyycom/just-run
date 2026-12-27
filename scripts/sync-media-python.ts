import { open, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkDirectory, regularFile } from "@just-run/paths";

export async function syncMediaPython(root: string) {
  async function checkAdapter(file: string) {
    await checkDirectory(dirname(file), root);
    const info = await regularFile(file);
    if (!info) throw new Error(file + "：缺少适配器文件");
    if (info.nlink !== 1n) throw new Error(file + "：适配器不能是硬链接");
    return info;
  }

  const original = join(root, "plugins/native-process/python.mjs");
  await checkAdapter(original);
  const source = await readFile(original);
  // 只为有差异的副本申请写权限。r+ 不创建、不截断；全部准备成功后才开始写。
  await using handles = new AsyncDisposableStack();
  const changed = [];
  for (const kit of ["audio-kit", "image-kit", "plot-kit", "video-kit"]) {
    const path = `plugins/extensions/${kit}/python.mjs`;
    const file = join(root, path);
    const before = await checkAdapter(file);
    if ((await readFile(file)).equals(source)) continue;
    const handle = handles.use(await open(file, "r+"));
    changed.push({ path, file, handle, before });
  }
  for (const { file, handle, before } of changed) {
    const current = await handle.stat({ bigint: true });
    if (current.dev !== before.dev || current.ino !== before.ino || current.nlink !== 1n || current.ctimeNs !== before.ctimeNs) {
      throw new Error(file + "：适配器在准备期间已变化，请核对后重试");
    }
  }
  const updated: string[] = [];
  for (const { path, file, handle, before } of changed) {
    try {
      await handle.writeFile(source);
      if (before.size > source.length) await handle.truncate(source.length);
      updated.push(path);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : "写入失败";
      const prior = updated.length ? "；已更新：" + updated.join("、") : "";
      throw new Error(file + "：写入适配器失败，请核对文件内容，" + reason + prior, { cause });
    }
  }
  return updated;
}

if (import.meta.main) {
  try {
    if (process.argv.length > 2) throw new Error("用法：bun run sync:media-python（不接受参数）");
    for (const path of await syncMediaPython(dirname(import.meta.dirname))) console.log(path);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
