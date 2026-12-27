import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const declaration = { id: "@demo/image", fields: {
  quality: { type: "integer", maximum: 100 }, format: { type: "string", shared: true }, token: { secret: true },
} };

const stage = process.argv[2];
if (stage === "schema") {
  const fromSettings = createRequire(import.meta.resolve("@just-run/settings/schema"));
  const excluded = ["@just-run/contracts", "@just-run/contracts/slots"]
    .map(name => pathToFileURL(fromSettings.resolve(name)).href);
  const loaded = [];
  const hooks = registerHooks({ load(url, context, next) {
    if (excluded.includes(url)) loaded.push(url);
    return next(url, context);
  } });
  try {
    const { validateSettingsDeclaration } = await import("@just-run/settings/schema");
    validateSettingsDeclaration(declaration);
    for (const id of [42, "../stamp", "stamp@1", "@lab/CON.txt"]) {
      assert.throws(() => validateSettingsDeclaration({ ...declaration, id }), /settings\.id/, String(id));
    }
    assert.deepEqual(loaded, [], "校验声明不应加载动作模型和槽位解析");
  } finally {
    hooks.deregister();
  }
} else if (stage === "layers") {
  const { createSettings, createSharedSettings } = await import("@just-run/settings/layers");
  let calls = 0;
  const settings = createSettings(declaration, {}, {
    quality: async () => ++calls === 1 ? 101 : 85,
    format: () => "avif",
  });
  assert.throws(() => createSettings(declaration, {}, { token: () => "no" }), /凭据/);
  assert.throws(() => createSettings(declaration, {}, { unknown: () => 1 }), /声明/);
  await createSharedSettings([declaration]).set("user", "format", "png");
  await settings.set("user", "format", "webp");
  assert.deepEqual(settings.resolveSync("format"), { values: { format: "webp" }, sources: { format: "user" } });
  await settings.unset("user", "format");
  assert.deepEqual(await settings.resolve("format"), { values: { format: "png" }, sources: { format: "shared:user" } });
  assert.deepEqual(settings.inspect("quality").defaults, ["quality"]);
  assert.deepEqual(await settings.check(), { ok: false, defaults: ["quality"] });
  assert.throws(() => settings.resolveSync("quality"), /异步/);
  assert.deepEqual((await settings.resolve("quality", { quality: 0 })).values, { quality: 0 });
  assert.equal(calls, 0);
  await assert.rejects(settings.resolve("quality"), /quality.*maximum/);
  assert.deepEqual(await settings.resolve("quality"), { values: { quality: 85 }, sources: { quality: "default" } });
  assert.equal(calls, 2);
  await createSharedSettings([declaration]).unset("user", "format");
  assert.equal((await settings.resolve("format")).values.format, "avif");
  assert.equal(calls, 2);
  await assert.rejects(settings.set("user", "quality", '{"$defaults":{}}'), /quality/);
} else {
  assert.equal(stage, "default");
  const { createSettings } = await import("@just-run/settings");
  const settings = createSettings({ ...declaration, fields: { quality: 80 } });
  assert.equal(settings.inspect("quality").requests.length, 1);
  assert.deepEqual((await settings.resolve("quality", { quality: 75 })).values, { quality: 75 });
  await assert.rejects(settings.resolve("quality"), /@just-run\/(execution|local)/);
}
