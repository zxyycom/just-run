import { join } from "node:path";

const manifests = { python: "pyproject.toml", rust: "Cargo.toml" };

export function locate({ language }) {
  if (!Object.hasOwn(manifests, language)) throw new Error("locate：language 须为 python 或 rust");
  const directory = join(import.meta.dirname, language);
  return { directory, manifest: join(directory, manifests[language]) };
}
