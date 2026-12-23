# 用 mdpeek 阅读 Markdown 及关联文档

准备受信的 mdpeek 发行目录（含 `jr.yaml` 和版本子目录）及同版插件包。作者在 PATH 中准备好支持 `pack`、`build`、`publish` 的 `global-jr` 后，可在 mdpeek 源码根运行 `npm ci` 和 `npm run pack:jr -- "<新输出目录>"`，生成下面用到的两份制品。使用方不需要 mdpeek 源码。

按[源码运行说明](../../docs/development/guide.md#从本仓运行)准备 JR，确保有 pnpm 11.9.0 和 tar。在 JR 仓库根运行[集成测试](../../tests/integrations/mdpeek.integration.ts)：

```sh
node tests/integrations/mdpeek.integration.ts "<输出目录>/mdpeek" "<输出目录>/mdpeek.tgz"
```

测试在独立临时目录中用 `global-jr add` 离线安装插件包，把目录发行物复制到 `JR_HOME/sources/local/mdpeek`，分别用 `global-jr use mdpeek --source local` 和 `global-jr install --project .` 启用本机命令和[使用项目](reader/jr.yaml)的依赖。移开两份临时源后，对照命令的输出与退出码，检查动作示例、组合请求和链接。直接在仓库里运行使用项目不会自动安装依赖。

## 在使用项目中组合

在已安装依赖的使用项目副本中，将下列请求保存为 `request.yaml`，执行 `global-jr run request.yaml`。前两项对 [a.md](reader/a.md) 返回相同的 `{text, diagnostics}`：第一项直接供值，第二项由 [read](reader/read.yaml) 用局部 `$input` 供值。第三项返回零层和第一层的统计，第一层新增一条引用。

```yaml
tasks:
  - id: direct
    run: {$docs.read: {source: {file: a.md, depth: 1}}}
  - id: upstream
    run: {$read: {file: a.md, depth: 1}}
  - id: probe
    run: {$docs.probe: {source: {file: a.md, depth: 1}}}
```

[review](reader/review.yaml) 接收 `{title, query: {file, depth}, limit}`，把查询交给 [inspect](reader/inspect.yaml)，从结果中取引用数并与外层限额比较。输入 `{title: 入口, query: {file: a.md, depth: 1}, limit: 0}` 时有 1 条引用，报告返回 `fits: false`。
