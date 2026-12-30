import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { commandRuntime } from "@just-run/declarations/command-runtime";
import { launcher, type LauncherInfo } from "@just-run/cli/invocation";
import { failed } from "@just-run/cli/terminal";
import { findManifest } from "@just-run/sources/dependencies";
import { checkRuntime, hostVersion, withRuntime } from "@just-run/sources/release";
import { readCommands } from "@just-run/declarations/manifest";
import { object } from "@just-run/contracts/values";
import { commandTree } from "@just-run/declarations/discovery";
import { runStructuredCommand } from "@just-run/local/command";
import { writeTerminal } from "@just-run/cli/output";

// 源码入口按导出名读取同一份启动参数。共用制品在启动时按同一名字选择参数。
export async function startSource(manifest?: string, { globalLauncherEntry }: Pick<LauncherInfo, "globalLauncherEntry"> = {}) {
  try {
    // 启动器所在的外层项目提供宿主；调用目录只用于选择要运行的项目。
    manifest ??= await findManifest(dirname(import.meta.dirname));
    if (!manifest) throw new Error("启动器外层缺少宿主项目 jr.yaml");
    const definition = await readCommands(manifest, undefined, ["buildRuntime"]);
    const name = process.env.JR_INVOKED_AS || definition.defaultCli;
    const runtimes = definition.doc.buildRuntime;
    if (!name || !object(runtimes) || !Object.hasOwn(runtimes, name)) {
      throw new Error(definition.file + "：找不到启动声明 buildRuntime." + (name ?? "<defaultCli>"));
    }
    const runtime = commandRuntime(definition.file, name, runtimes[name]);
    const run = async (args: string[]) => runStructuredCommand(await commandTree(definition, name), args, { invocation: launcher() });
    const { doc } = definition;
    await withRuntime(hostVersion(doc.name, doc.version), async () => {
      checkRuntime(definition.runtime, definition.file);
      if (runtime.start) {
        const { start } = await import(pathToFileURL(runtime.start).href);
        if (typeof start !== "function") throw new Error(runtime.start + "：缺少 start 函数");
        const command = Object.assign(run, { defaultCli: definition.defaultCli, sourceManifest: definition.file, globalLauncherEntry });
        if (runtime.options) await start(command, runtime.options);
        else await start(command);
      } else {
        writeTerminal(await run(process.argv.slice(2)));
      }
    });
  } catch (error) {
    writeTerminal(failed(error));
  }
}
