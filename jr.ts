import { resolve } from "node:path";
import { startSource } from "./plugins/launcher/source.ts";

await startSource(resolve(import.meta.dirname, "jr.yaml"));
