import { copyFile, mkdir, realpath } from "node:fs/promises";
import type { TestContext } from "node:test";
import { projectWorkspace } from "../../support/workspace.ts";

export async function developmentWorkspace(t: TestContext, defaults: string[], scripts: string[]) {
  const lab = await projectWorkspace(t);
  await lab.put("package.json", { type: "module" });
  await lab.put("scripts/dev-plugins.json", defaults);
  // 首装直接读值工具，门禁还需按包导出解析它。合成仓库的文档由用例提供。
  await mkdir(lab.file("plugins/contracts"), { recursive: true });
  const paths = ["dev-plugins", ...scripts].map(script => "scripts/" + script + ".ts");
  for (const path of [...paths, "plugins/contracts/values.ts", "plugins/contracts/package.json"]) {
    await copyFile(new URL("../../../" + path, import.meta.url), lab.file(path));
  }
  return { ...lab, root: await realpath(lab.path) };
}
