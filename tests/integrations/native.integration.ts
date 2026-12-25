// node tests/integrations/native.integration.ts <decision-records 可执行文件>
import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readDocument } from "../../plugins/project/config.ts";
import { object } from "../../plugins/contracts/model.ts";

if (!process.argv[2]) throw new Error("请传入 decision-records 0.2.8 可执行文件");
const program = resolve(process.argv[2]);
const root = resolve(import.meta.dirname, "../..");
await using tmp = await mkdtempDisposable(join(tmpdir(), "jr decision-"));
const cwd = tmp.path;
const env = {
  SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, HOME: cwd, USERPROFILE: cwd,
  TMPDIR: cwd, TEMP: cwd, TMP: cwd, JR_HOME: join(cwd, "home"), JR_INVOKED_AS: "global-jr",
};
await cp(join(root, "examples/decision"), cwd, { recursive: true });
const file = join(cwd, "jr.yaml");
const doc = await readDocument(file);
assert(object(doc) && object(doc.plugins) && object(doc.plugins.records));
doc.plugins.records.native = program;
assert(Array.isArray(doc.plugins.records.args));
doc.plugins.records.args.unshift("--root", cwd);
await writeFile(file, JSON.stringify(doc));

function run(command: string, args: string[]) {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    cwd, env, encoding: "utf8", windowsHide: true, timeout: 15_000,
  });
  if (error) throw error;
  return { status, stdout, stderr };
}
const version = run(program, ["--version"]);
assert.equal(version.status, 0, version.stderr);
assert.equal(version.stdout.trim(), "decision-records 0.2.8");
async function compare(args: string[], code: number, sample?: string) {
  const direct = run(program, ["--decisions-dir", "sample decisions", ...args]);
  assert.equal(direct.status, code, direct.stderr);
  const expected: unknown = JSON.parse(direct.stdout);
  assert(object(expected));
  const request = join(cwd, sample ?? "query.json");
  if (!sample) await writeFile(request, JSON.stringify({ run: { $records: args } }));
  const jr = run(process.execPath, [sourceLauncher, "run", request]);
  assert.equal(jr.status, code, jr.stderr);
  if (code === 0) {
    assert.equal(jr.stderr, direct.stderr);
    const rows: unknown = JSON.parse(jr.stdout);
    assert(Array.isArray(rows) && rows.length === 1 && object(rows[0]));
    assert.deepEqual(rows[0].result, expected);
  } else {
    assert.equal(jr.stdout, "");
    assert.deepEqual(JSON.parse(jr.stderr), expected);
  }
  const details = code === 0 ? expected.result : expected.error;
  assert(object(details));
  return details;
}

const list = ["list", "--json"];
const result = await compare(list, 0, "list.yaml");
assert.partialDeepStrictEqual(result.source, { kind: "published-index" });
assert(Array.isArray(result.records) && result.records.length === 1);
assert.partialDeepStrictEqual(result.records[0], { decisionId: "261201-color-mode" });
assert.deepEqual((await compare([...list, "--tag", "other"], 0)).records, []);
const show = await compare(["show", "261201-color-mode", "--json"], 0);
assert(Array.isArray(show.warnings) && show.warnings.length > 0);
console.log("Decision 0.2.8：空格路径、记录、索引来源、无命中和正文版本警告通过");
assert.equal((await compare([...list, "--related-to", "invalid/selector"], 1)).code, "selector-not-found");
assert.equal((await compare([...list, "--limit", "bad"], 2)).code, "invalid-arguments");
console.log("无效选择器和非法参数：结构化错误、退出码 1 和 2 通过");
