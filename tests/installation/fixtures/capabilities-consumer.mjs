import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const fromMatcher = createRequire(import.meta.resolve("@just-run/capabilities"));
const model = pathToFileURL(fromMatcher.resolve("@just-run/contracts")).href;
const loaded = new Set();
const hooks = registerHooks({ load(url, context, next) {
  loaded.add(url);
  return next(url, context);
} });
try {
  const { match, capabilityMatcher } = await import("@just-run/capabilities");
  const groups = { large: { images: { max: 6 } } };
  assert.equal(match({ groups, match: { images: 6 } }).status, "match");
  const check = capabilityMatcher({ images: 7 });
  assert.equal(check(groups).status, "miss");
  assert.equal(check({}).status, "unknown");
  assert(!loaded.has(model), "匹配不应加载动作模型");
} finally {
  hooks.deregister();
}
