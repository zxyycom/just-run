import { comfy, createGenerate } from "../../dist/generate.mjs";
import { origin, shared } from "./site.mjs";

const { plugin, ...spec } = createGenerate({
  ...shared, origin, model: "fixture", maxMedia: 3,
  uploads: { upload: ["reference_image"] },
  submit: { submit: 1 }, inFlight: { in_flight: 1 },
  module: comfy(({ prompt, orderedMedia }) => ({
    "1": { inputs: { text: prompt, media: orderedMedia } },
  })),
});

export { spec };
export default plugin.default;
export const { resume, cancel } = plugin;
