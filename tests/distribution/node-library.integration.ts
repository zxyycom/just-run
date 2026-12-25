// node tests/distribution/node-library.integration.ts [完整构建目录]：从已安装的包取值，不借用作者的源码。
import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtempDisposable, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { artifact } from "../../plugins/build/artifact.ts";
import { withPnpm } from "../../plugins/pnpm/pnpm.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr node library-"));
const at = (name: string) => join(lab.path, name);
const project = at("source");
const app = at("app");
const cli = process.argv[2] ? resolve(process.argv[2], "just-run.min.mjs") : sourceLauncher;
process.env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: at("home"), HOME: lab.path, USERPROFILE: lab.path,
  TMPDIR: lab.path, TEMP: lab.path, TMP: lab.path, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  pnpm_config_offline: "true", pnpm_config_store_dir: at("store"),
};
function node(cwd: string, ...args: string[]) {
  return execFileSync(process.execPath, ["--no-global-search-paths", ...args], {
    cwd, stdio: "pipe", env: { ...process.env, JR_INVOKED_AS: "global-jr" }, encoding: "utf8", windowsHide: true, timeout: 45_000,
  }).trim();
}

await mkdir(project);
await mkdir(app);
const typescript = dirname(fileURLToPath(import.meta.resolve("typescript/package.json")));
await mkdir(join(project, "node_modules"));
await symlink(typescript, join(project, "node_modules/typescript"), "junction");
const manifest = {
  name: "text-count", version: "1.0.0", type: "module",
  main: "./count.ts", module: "./count.ts", typings: "./count.ts", typesVersions: { "*": { "*": ["count.ts"] } },
  exports: {
    "./raw/*": "./*", "./raw/count.ts": null,
    ".": "./count.ts", "./unit": { types: "./unit.d.mts", import: "./unit.mjs" }, "./data": "./data.json",
  },
  files: ["unit.mjs", "unit.d.mts", "data.json", "jr.yaml", "count.ts", "input.ts"],
};
await writeFile(join(project, "package.json"), JSON.stringify(manifest));
await writeFile(join(project, "input.ts"), "export type Input = { text: string };");
await writeFile(join(project, "count.ts"), [
  'import type { Input } from "./input.ts";',
  "export function count({ text }: Input) { return [...text].length; }",
].join("\n"));
await writeFile(join(project, "unit.mjs"), 'export const unit = "characters";');
await writeFile(join(project, "unit.d.mts"), 'export declare const unit: "characters";');
await writeFile(join(project, "data.json"), '{"value":42}');
node(project, cli, "pack", at("node.tgz"));

await writeFile(join(project, "jr.yaml"), [
  "defaultService: hidden",
  "exports:",
  "  actions: {count: ./count.ts#count, hidden: ./count.ts#count}",
  "  services: {hidden: {actions: [hidden]}}",
].join("\n"));
const mixed = await artifact({
  target: "pack", project, out: at("both.tgz"), entries: { modules: ["."], actions: ["count"] },
});
assert.equal(mixed.target, "pack");
assert.deepEqual(mixed.entries.modules, ["."]);
await artifact({ target: "pack", project, out: at("only.tgz"), entries: { modules: ["./unit"] } });
const failed = at("missing.tgz");
await assert.rejects(artifact({ target: "pack", project, out: failed, entries: { modules: ["./missing"] } }), /missing/);
await assert.rejects(readFile(failed), { code: "ENOENT" });
const actions = await artifact({ target: "pack", project, out: at("actions.tgz"), entries: { actions: ["count"] } });
assert.equal(actions.target, "pack");
assert.deepEqual(actions.entries, { cli: [], actions: ["count"] });
await assert.rejects(artifact({ target: "pack", project, out: failed, entries: { modules: [] } }), /入口/);
await writeFile(join(project, "package.json"), JSON.stringify({ ...manifest, exports: { ".": null } }));
await assert.rejects(artifact({ target: "pack", project, out: failed, entries: { modules: ["."] } }), /入口/);
await writeFile(join(project, "package.json"), JSON.stringify({
  ...manifest, exports: { ".": { types: "./missing.d.ts", import: "./unit.mjs" } },
}));
await assert.rejects(artifact({ target: "pack", project, out: failed, entries: { modules: ["."] } }), /missing.d.ts/);
await writeFile(join(project, "package.json"), JSON.stringify({ ...manifest, exports: { ".": "./unit.d.mts" } }));
await assert.rejects(artifact({ target: "pack", project, out: failed, entries: { modules: ["."] } }), /入口/);
const unused = join(project, "node_modules/unused");
await mkdir(unused);
await writeFile(join(unused, "package.json"), JSON.stringify({
  name: "unused", version: "1.0.0", exports: { ".": "./index.js", "./input": "./input.mts", "./unit": "./unit.ts" },
}));
await writeFile(join(unused, "index.js"), "module.exports = 7;");
await writeFile(join(unused, "input.mts"), 'export type Input = { unit: import("unused/unit").Unit };');
await writeFile(join(unused, "unit.ts"), 'export type Unit = "unused/unit";');
await writeFile(join(project, "package.json"), JSON.stringify({ ...manifest, dependencies: { unused: "1.0.0" } }));
await assert.rejects(artifact({
  target: "pack", project, out: failed, entries: { modules: ["."] }, packages: { unused: "inline" },
}), /unused.*inline/);
await assert.rejects(readFile(failed), { code: "ENOENT" });
await mkdir(join(project, "src"));
await writeFile(join(project, "package.json"), JSON.stringify({
  ...manifest, exports: { ".": "./src/count.mts" }, dependencies: { unused: "1.0.0" }, devDependencies: { typescript: "*" },
  peerDependencies: { unused: "^1.0.0", host: "^2" },
  peerDependenciesMeta: { unused: { optional: true }, host: { optional: true } },
}));
await writeFile(join(project, "tsconfig.json"), '{"compilerOptions":{"module":"NodeNext","rootDir":"src"},"include":["src"]}');
const entry = join(project, "src/count.mts");
const library = { target: "pack", project, entries: { modules: ["."] }, tsconfig: "./tsconfig.json" };
await writeFile(entry, 'export const data = new URL("./data.json", import.meta.url);');
await assert.rejects(artifact({ ...library, out: failed }), /import\.meta/);
await writeFile(entry, 'import value from "../node_modules/unused/index.js"; export const count = () => Number(value);');
await assert.rejects(artifact({ ...library, out: failed }), /包名导入依赖/);
await assert.rejects(readFile(failed), { code: "ENOENT" });
await writeFile(entry, 'import value from "unused"; export const count = () => Number(value);');
const external = await artifact({ ...library, out: at("external.tgz") });
assert.equal(external.target, "pack");
assert.deepEqual(external.dependencies, { unused: "external" });
await writeFile(join(project, "tsconfig.json"), JSON.stringify({
  compilerOptions: { module: "NodeNext", rootDir: "." }, include: ["src", "node_modules/unused"],
}));
await writeFile(entry, [
  'import value from "unused";',
  'export type Input = import("unused/input").Input;',
  'export type { Unit } from "unused/unit";',
  'export const count = (input: Input) => Number(value);',
].join("\n"));
const bundled = await artifact({
  ...library, version: "1.0.1", out: at("inline.tgz"), packages: { unused: "inline" },
});
assert.equal(bundled.target, "pack");
assert.deepEqual(bundled.dependencies, { unused: "inline" });
await rename(project, at("retired"));

await writeFile(join(app, "package.json"), JSON.stringify({
  name: "consumer", private: true, type: "module",
  dependencies: {
    standalone: "file:../node.tgz", "text-count": "file:../both.tgz", only: "file:../only.tgz",
    actions: "file:../actions.tgz", bundled: "file:../inline.tgz",
  },
}));
await withPnpm({ operation: "install", directory: app }, async () => {});
for (const name of ["standalone", "only", "bundled"]) {
  await assert.rejects(readFile(join(app, "node_modules", name, "jr.yaml")), { code: "ENOENT" });
}
const installed = JSON.parse(await readFile(join(app, "node_modules", "standalone", "package.json"), "utf8"));
const inline = JSON.parse(await readFile(join(app, "node_modules", "bundled", "package.json"), "utf8"));
assert(!Object.hasOwn(inline, "devDependencies"));
assert(!Object.hasOwn(inline.dependencies ?? {}, "unused"));
assert.deepEqual(inline.peerDependencies, { host: "^2" });
assert.deepEqual(inline.peerDependenciesMeta, { host: { optional: true } });
assert.equal(installed.main, installed.exports["."].import);
assert.equal(installed.types, installed.exports["."].types);
for (const name of ["only", "actions"]) {
  const pkg = JSON.parse(await readFile(join(app, "node_modules", name, "package.json"), "utf8"));
  for (const field of ["main", "module", "types", "typings", "typesVersions"]) assert(!Object.hasOwn(pkg, field), field);
}
await writeFile(join(app, "check.mts"), [
  'import { count as inline, type Unit } from "bundled";',
  'const unitName: Unit = "unused/unit";',
  'if (inline({unit:unitName}) !== 7) throw new Error();',
  '// @ts-expect-error 内联包的纯类型子路径仍须约束入参。',
  'if (false) inline({unit:"wrong"});',
  'import { unit } from "only/unit";',
  'const label: "characters" = unit;',
  'import data from "standalone/data" with {type:"json"};',
  'if (data.value !== 42) throw new Error();',
  'import { count } from "standalone";',
  'import { count as second } from "text-count";',
  'const result: number = count({text:"abc"}) + second({text:"abc"});',
  'console.log(result);',
  '// @ts-expect-error text 必须是字符串；声明退化为 any 时应报未用指令。',
  'if (false) count({text:1});',
].join("\n"));
assert.equal(node(app, "check.mts"), "6");
node(app, join(typescript, "bin/tsc"), "--noEmit", "--strict", "--resolveJsonModule", "--module", "NodeNext", "--target", "ES2024", "check.mts");
assert.equal(node(app, "--input-type=module", "-e", 'import {unit} from "only/unit"; console.log(unit)'), "characters");
for (const key of ["standalone/raw/count.ts", "only", "text-count/unit", "actions", "actions/unit"]) {
  assert.throws(() => node(app, "--input-type=module", "-e", 'await import(' + JSON.stringify(key) + ')'),
    { stderr: /ERR_PACKAGE_PATH_NOT_EXPORTED/ });
}
await writeFile(join(app, "jr.yaml"), "plugins: {counter: {package: text-count}}\n");
await writeFile(join(app, "request.yaml"), "run: {$counter.count: {text: abcd}}\n");
assert.equal(JSON.parse(node(app, cli, "run", "request.yaml"))[0].result, 4);
console.log("纯 Node、模块裁剪、混合动作与严格类型消费通过。");
