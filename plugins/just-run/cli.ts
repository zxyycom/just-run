import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { commandRuntime } from "../build/composition.ts";
import { launcher } from "../cli/invocation.ts";
import { failed } from "./terminal.ts";
import { readProjectDefinition } from "../project/manifest.ts";
import { object } from "../../packages/runtime/core/model.ts";
import { commandTree, runStructuredCommand } from "../project/loader.ts";
import { writeTerminal } from "../cli/output.ts";

// 源码入口按导出名读取同一份启动参数。共用制品在启动时按同一名字选择参数。
try {
  const project = await readProjectDefinition(resolve(import.meta.dirname, "../../jr.yaml"));
  const name = process.env.JR_INVOKED_AS || project.defaultCli;
  const runtimes = project.doc.buildRuntime;
  if (!name || !object(runtimes) || !Object.hasOwn(runtimes, name)) {
    throw new Error(project.file + "：找不到启动声明 buildRuntime." + (name ?? "<defaultCli>"));
  }
  const runtime = commandRuntime(project.file, name, runtimes[name]);
  const run = async (args: string[]) => runStructuredCommand(await commandTree(project, name), args, { invocation: launcher() });
  if (runtime.start) {
    const { start } = await import(pathToFileURL(runtime.start).href);
    if (typeof start !== "function") throw new Error(runtime.start + "：缺少 start 函数");
    const command = Object.assign(run, { defaultCli: project.defaultCli });
    if (runtime.options) await start(command, runtime.options);
    else await start(command);
  } else {
    writeTerminal(await run(process.argv.slice(2)));
  }
} catch (error) {
  writeTerminal(failed(error));
}
