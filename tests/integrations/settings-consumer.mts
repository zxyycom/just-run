import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { SettingsProviders } from "@just-run/settings";
import type { CallSettingsAction, RunSettingsRequest } from "@just-run/settings/explicit";

// 在首次导入前跟踪包内引用，防止绝对路径回到仍存在的作者目录。
const roots = ["@just-run/settings", "@just-run/settings-copy"].map(name => {
  const root = new URL("./node_modules/" + name + "/", import.meta.url);
  assert.ok(import.meta.resolve(name).startsWith(root.href));
  return root;
});
const manifest = JSON.parse(await readFile(new URL("package.json", roots[0]), "utf8"));
const dependencies = Object.keys(manifest.dependencies ?? {});
const policy = pathToFileURL(join(process.env.JR_HOME!, "policy.mjs")).href;
registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    const root = roots.find(candidate => context.parentURL?.startsWith(candidate.href));
    if (root) {
      const declared = dependencies.some(name => specifier === name || specifier.startsWith(name + "/"));
      assert.ok(declared || result.url === policy || result.url.startsWith(root.href) || result.url.startsWith("node:"),
        "Settings 加载了包外实现：" + specifier);
    }
    return result;
  },
});

const { validateSettingsDeclaration } = await import("@just-run/settings/schema");
const layers = await import("@just-run/settings/layers");
assert.deepEqual(layers.createSettings({ id: "static", fields: { quality: 75 } }).resolveSync().values, { quality: 75 });
// 同一包的主入口能执行全局 double，显式入口不能在缺项时借用它。
const explicit = await import("@just-run/settings/explicit");
const image = { id: "fixture", fields: { quality: 81, format: "png", width: 0 } };
const selection = { plugin: "fixture", field: "transform", from: "calculate" };
await assert.rejects(explicit.createSettings(image).resolve("width"), /RunSettingsRequest/);
await assert.rejects(explicit.bindSettingsCallback(selection).call(21), { code: "configuration" });
const run: RunSettingsRequest = async ({ run }, root) => {
  assert.equal(root, process.env.JR_HOME);
  assert.deepEqual(run, { $double: 32 });
  return 96;
};
const call: CallSettingsAction = async (name, input) => name === "double" && typeof input === "number"
  ? { ok: true, value: input * 3 } : { ok: false, code: "target-input" };
assert.equal((await explicit.createSettings(image, {}, run).resolve("width")).values.width, 96);
assert.equal(await explicit.bindSettingsCallback(selection, {}, call).call(21), 63);

const { createProviderReader, bindSettingsCallback, createSettings } = await import("@just-run/settings");
const quality = (value: unknown) => ({ id: "fixture", fields: { quality: { type: "integer", default: value } } });
validateSettingsDeclaration(quality(80));
assert.throws(() => validateSettingsDeclaration(quality("80")), /default\/quality/);
const providers: SettingsProviders = {};
createProviderReader({ providers });
const { default: readSettings } = await import("./settings-command.mts");
assert.deepEqual(await readSettings(), { quality: 67, source: "user", format: "webp", width: 64 });
const callback = bindSettingsCallback(selection);
assert.equal(callback.name, "double");
assert.equal(await callback.call(21), 42);

// 同一制品的两个独立副本交替执行动作，深度不能因切换副本而归零。
const copy = await import("@just-run/settings-copy");
assert.notEqual(copy.createSettings, createSettings);
const declaration = { id: "depth-fixture", fields: { depth: { type: "integer" } } };
const readers = [createSettings, copy.createSettings].map(create => create(declaration));
// @ts-expect-error 缺少请求类型时，随版声明可能把 load 退化成 any。
if (false) readers[0].inspect("depth").requests[0].load = "always";
let calls = 0;
const { depth } = await import(policy);
depth.read = async () => {
  calls++;
  if (calls > 64) throw Error("第 65 层不应进入动作");
  return (await readers[calls % 2].resolve("depth")).values;
};
await assert.rejects(readers[0].resolve("depth"), /嵌套深度 64/);
assert.equal(calls, 64);
