import assert from "node:assert/strict";
import { rename } from "node:fs/promises";
import { test } from "node:test";
import { readAll } from "@just-run/declarations/manifest";
import { parseRequest } from "@just-run/dsl/document";
import { show } from "../../plugins/manager/index.ts";
import { findSettings } from "../../plugins/manager/settings-discovery.ts";
import { actionManifest } from "../../scripts/tool-actions.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("随版清单只替换交付位置，保留嵌套数据和仍可用的默认动作", async t => {
  const { file, put } = await projectWorkspace(t);
  const extra = { commands: ["./raw.ts", null, false], nested: { plugins: [2, 1] } };
  const examples = [{ value: 1 }, { value: 2 }];
  const source = await readAll(await put("src/jr.yaml", {
    name: "sample", version: "1.0.0", description: "提供方说明", examples, extra,
    commands: { build: "./build.yaml" }, resources: { call: "./prepare.ts" },
    plugins: { devTool: { module: "./tool.ts", dev: true }, internal: "./helper.ts" },
    buildRuntime: { cmd: "./start.ts" }, buildWorkers: { job: "./worker.ts" }, deployment: { read: { action: "remote" } },
    defaultCli: "cmd", defaultService: "api", defaultAction: "write",
    exports: {
      cli: { cmd: "./cmd.ts" }, actions: { read: { module: "./read.ts", extra }, write: "./write.ts" },
      services: { api: { actions: ["read"] } }, triggers: { poll: {} }, custom: { actions: extra },
    },
  }));
  const actions = { read: { module: "../shared.mjs#read", extra } };
  const { content } = actionManifest(source, "2.0.0", actions);
  assert.deepEqual(parseRequest(content, "yaml"), {
    name: "sample", version: "2.0.0", description: "提供方说明", examples, extra,
    exports: { actions, custom: { actions: extra } },
  });
  await put("dist/jr.yaml", content);
  assert.partialDeepStrictEqual(await show({ in: file("dist"), kind: "plugin", name: "sample" }), {
    description: "提供方说明", examples,
  });
  const detail = await show({ in: file("dist"), kind: "action", name: "read" });
  assert.partialDeepStrictEqual(detail, { description: "" });
  assert(detail && typeof detail === "object" && !("example" in detail || "examples" in detail));
  const selected = actionManifest(source, "2.0.0", { write: "write.mjs" }, { resources: ["guide.md"] });
  assert.partialDeepStrictEqual(parseRequest(selected.content, "yaml"), { defaultAction: "write", resources: ["guide.md"] });
});

test("随版设置固定包名和外置 Schema，已有构建记录时不重读源码", async t => {
  const { file, put } = await projectWorkspace(t);
  const id = "@fixture/kit";
  const schema = { type: "object", properties: { quality: { type: "integer", default: 83 } } };
  await put("src/package.json", { name: id });
  await put("src/options.json", schema);
  const source = await readAll(await put("src/jr.yaml", {
    name: "sample", settings: { schema: "./options.json" }, exports: { actions: { read: "./read.ts" } },
  }));
  const shared = actionManifest(source, "2.0.0", { read: "../shared.mjs#read" });
  await rename(file("src"), file("offline"));
  const built = actionManifest(source, "2.0.0", { read: "read.mjs" }, { settings: { id, schema } });
  for (const [dir, manifest] of Object.entries({ shared, built })) {
    await put(dir + "/jr.yaml", manifest.content);
    assert.deepEqual(await findSettings(id, file(dir)), { id, schema });
  }
});

test("两个单独可读的契约内联后超过 1 MiB，不交付无法读取的随版清单", async t => {
  const { put } = await projectWorkspace(t);
  const source = await readAll(await put("src/jr.yaml", { name: "sample" }));
  const description = "甲".repeat(175_000);
  const action = () => ({ module: "read.mjs", schema: { type: "string", description } });
  const single = actionManifest(source, "1.0.0", { read: action() });
  assert.partialDeepStrictEqual(parseRequest(single.content, "yaml"), { exports: { actions: { read: action() } } });
  assert.throws(() => actionManifest(source, "1.0.0", { read: action(), copy: action() }),
    /src[/\\]jr\.yaml.*随版动作清单.*1 MiB/);
});

test("随版清单文本未超限，但内联 Schema 中的长路径超过展开预算", async t => {
  const { put } = await projectWorkspace(t);
  const source = await readAll(await put("src/jr.yaml", { name: "sample" }));
  // 长键只写一次，展开时每个数组成员的路径都包含它。
  const schema = { type: "object", examples: [{ ["x".repeat(9000)]: Array(1000).fill(0) }] };
  const read = { module: "read.mjs", schema };
  assert.throws(() => actionManifest(source, "1.0.0", { read }), /src[/\\]jr\.yaml.*随版动作清单.*清单展开超限/);
});
