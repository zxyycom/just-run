import { createUpload } from "../../dist/generate.mjs";
import { origin, shared } from "./site.mjs";

const { plugin, ...spec } = createUpload({
  ...shared, endpoint: origin + "/a/", scope: "fixture",
});

export { spec };
export default plugin.default;
export const { key, resume, cancel } = plugin;
