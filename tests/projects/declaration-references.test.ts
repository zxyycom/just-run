import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { runAction } from "../../plugins/cli/target.ts";
import { references } from "../../plugins/declarations/references.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("只收集本地清单、包和实际入口引用，区分运行、作者和构建用途", async t => {
  const { put, file } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", `plugins:
  book: ./other/jr.yaml
  pkg: {package: '@scope/tool'}
  named: {release: remote}
  remote: https://example.invalid/jr.yaml
exports:
  actions:
    run: {module: ./run.ts#run, schema: ./schema.json, example: ./not-a-file.ts}
  cli:
    report: ./report.yaml
    main:
      commands:
        $merge:
          - book#cli
          - added: {call: ./merged.ts#run}
commands: {check: ./check.yaml}
buildRuntime:
  main: {file: output.mjs, module: ./runtime.ts, start: ./start.ts}
buildWorkers: {worker: ./worker.ts}
resources: {call: ./resources.ts#prepare}
`);
  const got = await references({ file: manifest });
  assert.deepEqual(got.map(x => [x.field, x.path, x.kind, x.phase]).sort(), [
    ["/plugins/book", file("other/jr.yaml"), "manifest", "runtime"],
    ["/plugins/pkg/package", "@scope/tool", "package", "runtime"],
    ["/exports/actions/run/module", file("run.ts"), "module", "runtime"],
    ["/exports/actions/run/schema", file("schema.json"), "data", "runtime"],
    ["/exports/cli/report", file("report.yaml"), "data", "runtime"],
    ["/exports/cli/main/commands/$merge/1/added/call", file("merged.ts"), "module", "runtime"],
    ["/commands/check", file("check.yaml"), "data", "dev"],
    ["/buildRuntime/main/module", file("runtime.ts"), "module", "build"],
    ["/buildRuntime/main/start", file("start.ts"), "module", "build"],
    ["/buildWorkers/worker", file("worker.ts"), "module", "build"],
    ["/resources/call", file("resources.ts"), "module", "build"],
  ].sort());
});

test("只追踪生效的转引链，同一文件按使用位置分别报告开发和运行阶段", async t => {
  const { put, file } = await projectWorkspace(t);
  await put("bridge.yaml", "entry: ./shared.yaml#/action");
  await put("old.yaml", "entry: ./shared.yaml#/action");
  await put("shared.yaml", "action: {module: ./run.ts#run}");
  await put("unused.yaml", "module: ./unused.ts");
  const manifest = await put("jr.yaml", `defs: {unused: ./unused.yaml#}
plugins:
  tool: {$merge: [./old.yaml#/entry, ./bridge.yaml#/entry, {dev: true}]}
exports:
  actions:
    run: ./shared.yaml#/action
    shadowed: {$merge: [./unused.yaml#, {module: ./replacement.ts}]}
    replaced: {$merge: [{module: ./unused.yaml#/module}, {module: ./real.ts}]}
`);
  const got = await references({ file: manifest });
  assert.deepEqual(got.map(x => [x.field, x.path, x.kind, x.phase]).sort(), [
    ["/plugins/tool", file("bridge.yaml"), "data", "dev"],
    ["/plugins/tool", file("shared.yaml"), "data", "dev"],
    ["/plugins/tool/module", file("run.ts"), "module", "dev"],
    ["/exports/actions/run", file("shared.yaml"), "data", "runtime"],
    ["/exports/actions/run/module", file("run.ts"), "module", "runtime"],
    ["/exports/actions/shadowed/module", file("replacement.ts"), "module", "runtime"],
    ["/exports/actions/replaced/module", file("real.ts"), "module", "runtime"],
  ].sort());
});

test("native 只登记带目录的程序，子命令名、挂载和普通数据不冒充文件", async t => {
  const { put, file } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", `plugins:
  tool: {native: ../bin/tool, dev: true, args: [../arg.ts]}
exports:
  actions:
    launch: {native: ./runner}
    search: {native: grep}
  cli:
    main:
      options: {'--out': {default: ../output.ts}}
      commands:
        module: ./child.ts
        native: ./child.yaml
        alias: book#cli/view.ts
        data: {call: $tool, examples: [{module: ../example.ts}]}
resources: [./assets]
`);
  const got = await references({ file: manifest });
  assert.deepEqual(got.map(x => [x.field, x.path, x.kind, x.phase]).sort(), [
    ["/plugins/tool/native", file("../bin/tool"), "resource", "dev"],
    ["/exports/actions/launch/native", file("runner"), "resource", "runtime"],
    ["/exports/cli/main/commands/module", file("child.ts"), "module", "runtime"],
    ["/exports/cli/main/commands/native", file("child.yaml"), "data", "runtime"],
    ["/resources/0", file("assets"), "resource", "build"],
  ].sort());
});

test("公开 references 是只读动作，校验输入但不要求目标依赖已安装", async t => {
  const { put, file } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", "plugins: {tool: ./absent.yaml}");
  const { registry } = await loadActions(resolve("plugins/declarations/jr.yaml"), { target: "references" });
  assert.equal(registry.get("references")?.readOnly, true);
  assert.deepEqual(await runAction("references", { file: manifest }, registry), [
    { field: "/plugins/tool", path: file("absent.yaml"), kind: "manifest", phase: "runtime" },
  ]);
  await assert.rejects(references({ file: "relative.yaml" }), /绝对路径/);
  await assert.rejects(runAction("references", { file: manifest, extra: true }, registry), /references.*schema/);
});
