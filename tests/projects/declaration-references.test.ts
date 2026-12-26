import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadActions } from "../../plugins/local/requests.ts";
import { runAction } from "../../plugins/cli/target.ts";
import { validator } from "../../plugins/schema/schema.ts";
import { references } from "../../plugins/declarations/references.ts";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "jr-refs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, "jr.yaml") };
}

test("只收集声明引用并区分用途，不执行模块", async t => {
  const { dir, file } = await fixture(t);
  await writeFile(join(dir, "fragment.yaml"), 'action:\n  module: ./sub/action.ts#run\n');
  await writeFile(file, `name: demo
plugins:
  local: ./other/jr.yaml
  devtool: {module: ./tool.ts#run, dev: true}
  pkg: {package: '@scope/tool'}
  named: {release: remote}
exports:
  actions:
    action: ./fragment.yaml#/action
    direct: {module: ./action.ts#run, schema: ./schema.json, example: ./not-a-file.ts}
  cli:
    report: ./report.yaml
    print: {module: ./print.yaml, output: terminal}
    main:
      call: $local.invoke
      commands:
        nested: ./nested.ts#cli
        request: {call: ./request.yaml}
        alias: local#cli
        grouped:
          commands:
            $merge:
              - local#cli
              - added: {call: ./merged.ts#run}
commands:
  check: ./check.yaml
buildRuntime:
  main: {file: output.mjs, module: ./runtime.ts, start: ./start.ts}
buildWorkers:
  worker: ./worker.ts
resources:
  call: ./resources.ts#prepare
settings:
  schema: {type: object, properties: {file: {default: ./not-a-file.ts}}}
`);
  const got = await references({ file });
  assert.deepEqual(got.map(x => [x.field, x.path, x.kind, x.phase]).sort(), [
    ["/plugins/local", join(dir, "other/jr.yaml"), "manifest", "runtime"],
    ["/plugins/devtool/module", join(dir, "tool.ts"), "module", "dev"],
    ["/plugins/pkg/package", "@scope/tool", "package", "runtime"],
    ["/exports/actions/action", join(dir, "fragment.yaml"), "data", "runtime"],
    ["/exports/actions/action/module", join(dir, "sub/action.ts"), "module", "runtime"],
    ["/exports/actions/direct/module", join(dir, "action.ts"), "module", "runtime"],
    ["/exports/actions/direct/schema", join(dir, "schema.json"), "data", "runtime"],
    ["/exports/cli/report", join(dir, "report.yaml"), "data", "runtime"],
    ["/exports/cli/print/module", join(dir, "print.yaml"), "data", "runtime"],
    ["/exports/cli/main/commands/nested", join(dir, "nested.ts"), "module", "runtime"],
    ["/exports/cli/main/commands/grouped/commands/$merge/1/added/call", join(dir, "merged.ts"), "module", "runtime"],
    ["/exports/cli/main/commands/request/call", join(dir, "request.yaml"), "data", "runtime"],
    ["/commands/check", join(dir, "check.yaml"), "data", "dev"],
    ["/buildRuntime/main/module", join(dir, "runtime.ts"), "module", "build"],
    ["/buildRuntime/main/start", join(dir, "start.ts"), "module", "build"],
    ["/buildWorkers/worker", join(dir, "worker.ts"), "module", "build"],
    ["/resources/call", join(dir, "resources.ts"), "module", "build"],
  ].sort());
});

test("重复引用按消费位置和阶段报告，资源与无效输入保持边界", async t => {
  const { dir, file } = await fixture(t);
  await writeFile(join(dir, "shared.json"), JSON.stringify({ entry: { module: "./shared.ts#invoke" } }));
  await writeFile(file, `plugins:
  dev: { $ref: './shared.json#/entry' }
exports:
  actions:
    run: { $ref: './shared.json#/entry' }
resources: [./README.md, ./assets]
`);
  const result = await references({ file });
  assert.deepEqual(result.filter(item => item.kind === "data"), [
    { field: "/plugins/dev", path: join(dir, "shared.json"), phase: "runtime", kind: "data" },
    { field: "/exports/actions/run", path: join(dir, "shared.json"), phase: "runtime", kind: "data" },
  ]);
  assert.deepEqual(result.filter(item => item.kind === "resource").map(item => item.path), [
    join(dir, "README.md"), join(dir, "assets"),
  ]);
  await assert.rejects(() => references({ file: "relative.yaml" }), /绝对路径/);
  await assert.rejects(() => references({ file, extra: true }), /绝对路径/);
});

test("只追踪生效的转引链，按使用位置区分开发绑定与公开动作", async t => {
  const { dir, file } = await fixture(t);
  await writeFile(join(dir, "bridge.yaml"), "entry: ./shared.yaml#/action\n");
  await writeFile(join(dir, "old-bridge.yaml"), "entry: ./shared.yaml#/action\n");
  await writeFile(join(dir, "shared.yaml"), "action: {module: ../external.ts#run}\n");
  await writeFile(join(dir, "unused.yaml"), "module: ./unused.ts\n");
  await writeFile(file, `defs:
  unused: ./unused.yaml#
plugins:
  tool:
    $merge:
      - ./old-bridge.yaml#/entry
      - ./bridge.yaml#/entry
      - {dev: true}
exports:
  actions:
    run: ./shared.yaml#/action
    shadowed:
      $merge:
        - ./unused.yaml#
        - {module: ./replacement.ts}
    replaced:
      $merge:
        - {module: ./unused.yaml#/module}
        - {module: ./real.ts}
`);
  const got = await references({ file });
  const paths = got.filter(x => x.kind === "data").map(x => [x.field, x.path, x.phase]);
  assert.deepEqual(paths.sort(), [
    ["/plugins/tool", join(dir, "bridge.yaml"), "dev"],
    ["/plugins/tool", join(dir, "shared.yaml"), "dev"],
    ["/exports/actions/run", join(dir, "shared.yaml"), "runtime"],
  ].sort());
});

test("程序路径按 native 绑定解释，命令名、挂载和普通数据不冒充文件", async t => {
  const { dir, file } = await fixture(t);
  await writeFile(file, `plugins:
  tool: {native: ../bin/tool, dev: true, args: [../arg.ts]}
  named: {release: demo, source: official}
  cli: {module: https://example.org/jr.yaml}
exports:
  actions:
    launch: {native: ../runner, schema: ./input.json}
    search: {native: grep, args: [../input.yaml]}
  cli:
    main:
      options:
        '--out': {default: ../output.ts}
      commands:
        module: ./child.ts
        native: ./child.yaml
        alias: cli#cli/view.ts
        data: {call: $tool, examples: [{module: ../example.ts}]}
buildRuntime: {main: ../runtime.ts}
`);
  const got = await references({ file });
  assert.deepEqual(got.map(x => [x.field, x.path, x.kind, x.phase]).sort(), [
    ["/plugins/tool/native", join(dir, "../bin/tool"), "resource", "dev"],
    ["/exports/actions/launch/native", join(dir, "../runner"), "resource", "runtime"],
    ["/exports/actions/launch/schema", join(dir, "input.json"), "data", "runtime"],
    ["/exports/cli/main/commands/module", join(dir, "child.ts"), "module", "runtime"],
    ["/exports/cli/main/commands/native", join(dir, "child.yaml"), "data", "runtime"],
    ["/buildRuntime/main", join(dir, "../runtime.ts"), "module", "build"],
  ].sort());
});

test("公开 references 只读且校验输入与返回值，无需加载目标项目", async t => {
  const { dir, file } = await fixture(t);
  await writeFile(file, "plugins: {tool: ./absent.yaml}");
  const { registry } = await loadActions(join(process.cwd(), "plugins/declarations/jr.yaml"));
  const action = registry.get("references");
  assert.equal(action?.readOnly, true);
  const ref = { field: "/plugins/tool", path: join(dir, "absent.yaml"), kind: "manifest", phase: "runtime" };
  assert.deepEqual(await runAction("references", { file }, registry), [ref]);
  const input = validator(action.schema, "references.schema");
  const output = validator(action.resultSchema, "references.resultSchema");
  assert.ok(input && output);
  assert.ok(input({ file }));
  assert.equal(input({ file, extra: true }), false);
  assert.equal(input({}), false);
  assert.ok(output([ref]));
  assert.equal(output([{ ...ref, kind: "project" }]), false);
  assert.equal(output([{ ...ref, kind: "native" }]), false);
  assert.equal(output([{ ...ref, phase: "test" }]), false);
});
