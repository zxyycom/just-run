import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import type { SettingsProviders } from "@just-run/settings";

// 在首次导入前跟踪包内引用，防止绝对路径回到仍存在的作者目录。
const root = new URL("./node_modules/@just-run/settings/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
const dependencies = Object.keys(manifest.dependencies);
const policy = pathToFileURL(join(process.env.JR_HOME!, "policy.mjs")).href;
registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (context.parentURL?.startsWith(root.href)) {
      const declared = dependencies.some(name => specifier === name || specifier.startsWith(name + "/"));
      assert.ok(declared || result.url === policy || result.url.startsWith(root.href) || result.url.startsWith("node:"),
        "Settings 加载了包外实现：" + specifier);
    }
    return result;
  },
});

assert.ok(import.meta.resolve("@just-run/settings").startsWith(root.href));
const { createProviderReader, bindSettingsCallback, createSettings } = await import("@just-run/settings");
const providers: SettingsProviders = {};
createProviderReader({ providers });
const { default: readSettings } = await import("./settings-command.mts");
assert.deepEqual(await readSettings(), { quality: 67, source: "user", format: "webp" });
const callback = bindSettingsCallback({ plugin: "fixture", field: "transform", from: "calculate" });
assert.equal(callback.name, "double");
assert.equal(await callback.call(21), 42);

// 同一制品的两个独立副本交替执行动作，深度不能因切换副本而归零。
const copyPath = new URL("./node_modules/@just-run/settings-copy/index.mjs", import.meta.url).href;
const copy: typeof import("@just-run/settings") = await import(copyPath);
assert.notEqual(copy.createSettings, createSettings);
const declaration = { id: "depth-fixture", fields: { depth: { type: "integer" } } };
const readers = [createSettings, copy.createSettings].map(create => create(declaration));
let calls = 0;
const globals = globalThis as typeof globalThis & { __settingsDepth?: () => Promise<unknown> };
globals.__settingsDepth = async () => {
  calls++;
  if (calls > 64) throw Error("第 65 层不应进入动作");
  return (await readers[calls % 2].resolve("depth")).values;
};
try {
  await assert.rejects(readers[0].resolve("depth"), /嵌套深度 64/);
  assert.equal(calls, 64);
} finally {
  delete globals.__settingsDepth;
}
