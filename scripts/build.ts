// 分别打包，不生成共享 chunk。普通 CLI 不要求安装 Generate。
const outdir = process.argv[2] ?? "dist";
for (const [entry, naming] of [
  ["src/cli.ts", "just-run.min.mjs"],
  ["plugins/generate/index.ts", "generate.mjs"],
]) {
  const build = await Bun.build({
    entrypoints: [entry], target: "node", format: "esm", minify: true, outdir, naming,
  });
  if (!build.success) throw new AggregateError(build.logs, entry + " 构建失败");
  console.log(build.outputs[0].path);
}
