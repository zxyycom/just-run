import { copyFile, mkdir, realpath } from "node:fs/promises";
import type { TestContext } from "node:test";
import { projectWorkspace } from "../../support/workspace.ts";

export async function developmentWorkspace(t: TestContext, defaults: string[], scripts: string[]) {
  const lab = await projectWorkspace(t);
  await lab.put("package.json", { type: "module" });
  await lab.put("scripts/dev-plugins.json", defaults);
  // 首装从相对路径读取值工具，不能依赖已安装的包。
  await mkdir(lab.file("plugins/contracts"), { recursive: true });
  const paths = ["dev-plugins", ...scripts].map(script => "scripts/" + script + ".ts");
  for (const path of [...paths, "plugins/contracts/values.ts"]) {
    await copyFile(new URL("../../../" + path, import.meta.url), lab.file(path));
  }
  return { ...lab, root: await realpath(lab.path) };
}
