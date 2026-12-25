import { join } from "node:path";

export function locate() {
  const directory = import.meta.dirname;
  return { directory, manifest: join(directory, "pyproject.toml") };
}
