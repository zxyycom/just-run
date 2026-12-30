import { entryScript } from "../plugins/launcher/managed/entry.ts";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, parse, resolve } from "node:path";
import { checkDirectory } from "@just-run/paths";
import pkg from "../package.json" with { type: "json" };
import { emitModules } from "./node-modules.ts";

const [directory, ...extra] = process.argv.slice(2);
if (!directory?.trim() || directory.startsWith("-") || extra.length) {
  throw new Error("用法：bun run build:managed <新目录>");
}
const out = resolve(directory);
const root = dirname(import.meta.dirname);
const source = "plugins/launcher/managed";
const bin = { jr: "bin/jr", "global-jr": "bin/global-jr", "jr-admin": "bin/jr-admin" };
await checkDirectory(dirname(out), parse(out).root);
await mkdir(dirname(out), { recursive: true });
await mkdir(out, { mode: 0o700 });
try {
  const dependencies = await emitModules(root, out, [source + "/dispatch.ts", source + "/admin.ts"]);
  const manifest = { name: "just-run-managed", type: "module", private: true, engines: pkg.engines, bin, dependencies };
  await writeFile(join(out, "package.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  await mkdir(join(out, "bin"));
  for (const [name, file] of Object.entries(bin)) {
    await writeFile(join(out, file), entryScript(name), { flag: "wx", mode: 0o755 });
  }
  console.log(JSON.stringify({ directory: out, bin, dependencies }));
} catch (cause) {
  await rm(out, { recursive: true, force: true });
  throw cause;
}
