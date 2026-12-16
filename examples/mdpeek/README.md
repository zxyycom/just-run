# 用 mdpeek 阅读 Markdown 及关联文档

在 Just Run 仓库根运行 `node workflows/mdpeek.ts <mdpeek 源码目录>`。需要 Node 24、Bun 和本地已构建的 mdpeek 0.1.0（含构建依赖、`src/cli.ts` 和对照制品 `dist/mdpeek.min.mjs`）。

工作流把 [作者清单](jr.yaml) 中的命令入口在临时目录替换为传入的源码入口，再用 `jr build` 和 `jr publish` 生成本地发行源。独立命令 `mdpeek.mjs` 只需 Node；[探测动作](probe.mjs) 调用同目录的这条命令，解析 `--probe` 返回的 JSON。源码、制品和安装目录均无需写入本仓。

[使用项目](reader/jr.yaml) 以 `docs` 为依赖别名。下面两项对同一份 [a.md](reader/a.md) 返回相同的分层统计；第二项由 [read](reader/read.yaml) 用局部 `$input` 供值。

```yaml
tasks:
  - id: direct
    run: {$docs.probe: {source: {file: a.md, depth: 1}}}
  - id: upstream
    run: {$read: {file: a.md, depth: 1}}
```

[review](reader/review.yaml) 接收 `{title, query: {file, depth}, limit}`，把查询交给 [inspect](reader/inspect.yaml)，从结果中取引用数并与外层限额比较。输入 `{title: 入口, query: {file: a.md, depth: 1}, limit: 0}` 时有 1 条引用，报告返回 `fits: false`。
