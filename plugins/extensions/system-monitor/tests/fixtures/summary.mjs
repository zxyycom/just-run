export default async function summarize({ source }, ctx) {
  const { host, gpuStatus, gpu } = await ctx.get(source);
  return { free: host.map(row => row.freeBytes), gpuStatus, devices: gpu.length };
}
