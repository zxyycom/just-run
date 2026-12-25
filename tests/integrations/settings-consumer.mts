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
const { createProviderReader, bindSettingsCallback } = await import("@just-run/settings");
const providers: SettingsProviders = {};
createProviderReader({ providers });
const { default: readSettings } = await import("./settings-command.mts");
assert.deepEqual(await readSettings(), { quality: 67, source: "user", format: "webp" });
const callback = bindSettingsCallback({ plugin: "fixture", field: "transform", from: "calculate" });
assert.equal(callback.name, "double");
assert.equal(await callback.call(21), 42);
