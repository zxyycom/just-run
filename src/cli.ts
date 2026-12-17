import { resolve } from "node:path";
import { start } from "../plugins/build/start.ts";
import { listProject, runStructuredCommand } from "./project.ts";

await start(async args => {
  const manifest = resolve(import.meta.dirname, "../jr.yaml");
  const entries = await listProject(manifest);
  const cli = entries.find(entry => entry.kind === "cli" && entry.name === "jr");
  if (cli?.kind !== "cli" || !cli.tree) throw new Error(manifest + "：缺少 exports.cli.jr 命令树");
  return runStructuredCommand({ ...cli, name: process.env.JR_INVOKED_AS || cli.name }, args);
});
