import { startSource } from "./source.ts";

await startSource(undefined, { globalLauncherEntry: import.meta.filename });
