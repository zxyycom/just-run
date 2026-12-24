# 用 mdpeek 阅读 Markdown 及关联文档

[使用项目](reader/jr.yaml)把 mdpeek 绑定为 `docs`。在安装好依赖的项目副本中运行 `global-jr run sample.yaml`，对照[示例请求](reader/sample.yaml)查看三项结果：

| 项目 | 供值方式 | 预期结果 |
| --- | --- | --- |
| `direct` | 直接向 `$docs.read` 传入 `source` | [a.md](reader/a.md) 的正文和链接索引在 `text` 中，提示在 `diagnostics` 中 |
| `upstream` | [read](reader/read.yaml) 用局部 `$input` 给同一槽位供值 | 与 `direct` 相同 |
| `probe` | 以相同文件和深度调用 `$docs.probe` | 第 0 层和第 1 层的统计，第 1 层新增 1 条引用 |

[review](reader/review.yaml) 接收 `{title, query: {file, depth}, limit}`，把查询交给 [inspect](reader/inspect.yaml)，从结果中取引用数并与外层限额比较。输入 `{title: 入口, query: {file: a.md, depth: 1}, limit: 0}` 时有 1 条引用，报告返回 `fits: false`。

## 在隔离目录复跑

按[源码运行说明](../../docs/development/guide.md#从本仓运行)准备 JR、pnpm 11.9.0 和 tar。另备受信的 mdpeek 同版目录发行物和插件包。示例以 mdpeek 0.2.0 为验收版本；如需自行制备，按该版本随附的 README「从源码打包」操作。在 JR 根目录运行：

```sh
node tests/integrations/mdpeek.integration.ts "<输出目录>/mdpeek" "<输出目录>/mdpeek.tgz"
```

[集成测试](../../tests/integrations/mdpeek.integration.ts)在独立的 `JR_HOME` 中准备本地源；为使用项目副本安装并锁定目录版，在另一份相同组合的项目副本用 `global-jr add` 安装插件包。移开临时源后，测试运行上述请求、核对嵌套和并发取值，并对照两种命令的输出与退出码。

## 只接入一种制品

使用目录发行物时，将发行目录放入 `JR_HOME/sources/local/mdpeek`，在示例项目副本运行 `global-jr install --project .`。仅使用插件包时，将副本 `jr.yaml` 的 `docs` 改为 `{package: mdpeek}`，在带 `package.json` 的项目副本运行 `global-jr add "<插件包.tgz>" --project .`。两种方式任选其一，然后运行 `global-jr run sample.yaml`；上述集成测试则需要两份同版制品做对照。
