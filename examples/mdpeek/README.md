# 用 mdpeek 阅读 Markdown 及关联文档

按[源码运行说明](../../docs/development/guide.md#从本仓运行)准备 Just Run 和 Bun，另备已构建的 mdpeek 0.1.0 源码目录（含构建依赖、`src/cli.ts` 和对照制品 `dist/mdpeek.min.mjs`）。在 Just Run 仓库根目录运行 [`node tests/integrations/mdpeek.integration.ts "<mdpeek 源码目录>"`](../../tests/integrations/mdpeek.integration.ts)。

集成测试在临时目录中把[作者清单](jr.yaml)的命令入口替换成传入的源码入口，构建并发布到临时 `feed/`，再为[使用项目](reader/jr.yaml)安装依赖。直接在仓库的 `reader/` 下运行会缺少这个发行源。

独立命令 `mdpeek.mjs` 只需 Node。[探测动作](probe.mjs) 调用同目录的这条命令，解析 `--probe` 返回的 JSON。

下面是集成测试在临时 `reader/` 中执行的请求。`docs` 是依赖别名，两项对 [a.md](reader/a.md) 返回相同的分层统计；第二项由 [read](reader/read.yaml) 用局部 `$input` 供值。

```yaml
tasks:
  - id: direct
    run: {$docs.probe: {source: {file: a.md, depth: 1}}}
  - id: upstream
    run: {$read: {file: a.md, depth: 1}}
```

[review](reader/review.yaml) 接收 `{title, query: {file, depth}, limit}`，把查询交给 [inspect](reader/inspect.yaml)，从结果中取引用数并与外层限额比较。输入 `{title: 入口, query: {file: a.md, depth: 1}, limit: 0}` 时有 1 条引用，报告返回 `fits: false`。
