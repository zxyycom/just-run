import { counts } from "./counts.mjs";

export default async function video({ prompt, duration, ratio, media }, ctx) {
  const job = ++counts.generate;
  const inputs = [];
  for (const item of media) {
    const source = await ctx.get(item.from);
    const value = item.via ? await ctx.call(item.via, source) : source;
    inputs.push({ role: item.role, value });
  }
  return { job, prompt, duration, ratio, media: inputs };
}
