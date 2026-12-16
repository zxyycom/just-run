export async function check({ source, layers }, ctx) {
  const query = await ctx.get(source);
  const last = (await ctx.get(layers)).at(-1);
  return { query, links: last.links, reached: last.depth === query.depth };
}

export async function report({ before, check, after }, ctx) {
  const request = await ctx.get(before);
  const result = await ctx.call(check, request.query);
  const current = await ctx.get(after);
  return { title: request.title, result, limit: current.limit, fits: result.links <= current.limit };
}
