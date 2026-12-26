import { createSettings } from "@just-run/settings-requests";

export default async function readSettings() {
  const settings = createSettings({ id: "fixture", fields: { quality: 81, format: "png" } });
  const { values, sources } = await settings.resolve(["quality", "format"]);
  return { quality: values.quality, source: sources.quality, format: values.format };
}
