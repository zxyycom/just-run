// node tests/installation/management-author.integration.ts <完整构建目录>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { object } from "../../plugins/contracts/model.ts";
import { moduleParts } from "../../plugins/contracts/model.ts";
import { readDocument } from "../../plugins/dsl/document.ts";

if (!process.argv[2]) throw new Error("请指定独占的完整构建目录");
const dist = resolve(process.argv[2]);
await using lab = await mkdtempDisposable(join(tmpdir(), "jr-management-author-"));
const author = join(lab.path, "author");
const home = join(lab.path, "home");
await mkdir(author);
await writeFile(join(author, "jr.yaml"), JSON.stringify({
  name: "probe", version: "1.0.0", description: "作者构建验证",
  exports: { cli: { probe: "./main.mjs" } },
}));
await writeFile(join(author, "main.mjs"), 'console.log("manager-author-ok");\n');
const manifest = join(dist, "plugins/just-run/project/jr.yaml");
const doc = await readDocument(manifest);
assert(object(doc) && object(doc.exports) && object(doc.exports.actions));
const previous = process.env.JR_HOME;
process.env.JR_HOME = home;
try {
  for (const name of ["install", "use"]) {
    const entry: unknown = doc.exports.actions[name];
    assert(typeof entry === "string");
    const { path, member } = moduleParts(entry, name);
    const provider = await import(pathToFileURL(resolve(dirname(manifest), path)).href);
    const result = await provider[member ?? "default"]({ global: true, target: author });
    assert.equal(result.manifests.length, 1);
  }
  const output = execFileSync(process.execPath, [join(dist, "just-run.min.mjs"), "probe"], {
    cwd: lab.path, encoding: "utf8", timeout: 45_000,
    env: { ...process.env, HOME: lab.path, JR_HOME: home, JR_INVOKED_AS: "global-jr" },
  });
  assert.equal(output.trim(), "manager-author-ok");
} finally {
  if (previous === undefined) delete process.env.JR_HOME;
  else process.env.JR_HOME = previous;
}
console.log("随版管理动作构建并启用作者目录，通过独立入口运行。");
