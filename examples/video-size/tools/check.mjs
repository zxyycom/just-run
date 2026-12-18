export default async function check({ source, minWidth }, ctx) {
  const result = await ctx.call(source);
  const width = result?.streams?.[0]?.width;
  if (!Number.isSafeInteger(width) || width <= 0) {
    throw new Error("无法取得视频宽度，请检查输入文件是否有可读的视频流");
  }
  return { width, meetsMinimum: width >= minWidth };
}
