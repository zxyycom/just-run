import { resolve } from "node:path";
import { authorCommand } from "../plugins/build/author.ts";

const manifest = resolve(import.meta.dirname, "../jr.yaml");
console.log(JSON.stringify(await authorCommand(manifest, "build", process.argv.slice(2))));
