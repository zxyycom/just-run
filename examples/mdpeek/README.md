# 用 mdpeek 阅读 Markdown 及关联文档

[使用项目](reader/jr.yaml)把 mdpeek 绑定为 `docs`。按[接入制品](#接入一种制品)准备项目副本，运行 `global-jr run sample.yaml`，对照[示例请求](reader/sample.yaml)查看三项结果：

| 项目 | 供值方式 | 预期结果 |
| --- | --- | --- |
| `direct` | 直接向 `$docs.read` 传入 `source` | `text` 包含 [a.md](reader/a.md) 的读文输出及索引，`diagnostics` 是诊断流文本 |
| `upstream` | [read](reader/read.yaml) 用局部 `$input` 给同一槽位供值 | 与 `direct` 相同 |
| `probe` | 以相同文件和深度调用 `$docs.probe` | 第 0 层和第 1 层的统计，第 1 层新增 1 条引用 |

[review](reader/review.yaml) 接收 `{title, query: {file, depth}, limit}`，把查询交给 [inspect](reader/inspect.yaml)，从结果中取引用数并与外层限额比较。输入 `{title: 入口, query: {file: a.md, depth: 1}, limit: 0}` 时有 1 条引用，报告返回 `fits: false`。

## 接入一种制品

把 `reader/` 整个复制到隔离工作目录，用独立的 `JR_HOME`，在项目副本根目录操作：

| 已有制品 | 接入步骤 |
| --- | --- |
| 目录发行物 | 将包含发行清单 `jr.yaml` 的目录复制到 `JR_HOME/sources/local/mdpeek`，保留示例的 `docs` 绑定，运行 `global-jr install --project .`。 |
| 插件包 | 副本中准备 `package.json`（如 `{"name":"reader","private":true}`），将 `plugins.docs` 改为 `{package: mdpeek}`。用 pnpm 11.9.0 和 tar 运行 `global-jr add "<插件包路径.tgz>" --project .`。 |

在同一目录运行 `global-jr run sample.yaml`。示例的 `file: a.md` 从使用方项目读取。

## 在隔离目录复跑

按[源码运行说明](../../docs/development/guide.md#从本仓运行)准备 JR、pnpm 11.9.0 和 tar。另备受信的 mdpeek 同版目录发行物和插件包。示例以 mdpeek 0.2.0 为验收版本；如需自行制备，按该版本随附的 README「从源码打包」操作。在 JR 根目录运行：

```sh
node tests/integrations/mdpeek.integration.ts "<输出目录>/mdpeek" "<输出目录>/mdpeek.tgz"
```

脚本分别安装两份制品，再移开临时安装源。两路都运行示例，核对嵌套和并发取值、缺文件时失败、改写文件后读到新正文和诊断；另对照两种命令的输出与退出码。该验收需要实际制品，不能以 mdpeek 源码目录代替。
