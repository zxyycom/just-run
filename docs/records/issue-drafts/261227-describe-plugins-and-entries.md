# 怎样从插件和动作找到能力、示例和同版文档？

状态：已收束 · 2026-12-27

[Paths](../../../plugins/paths/jr.yaml) 能计算文件指纹，却没有公开动作或命令。从入口列表反推插件，会漏掉这样的模块库。反过来，把插件的示例补给每个动作，又可能给出缺少必填参数的输入。

## 怎样找到只有模块的插件？

[从所选环境的清单识别插件](../decisions/261227-search-local-plugins-and-entries.md)，再按需查入口。列依赖、搜索和点查都用 [Sources](../../../plugins/sources/README.md) 解析同一绑定，避免在项目和全局的同名别名之间选错版本。

例如，在把 Paths 绑定为 `paths` 的项目根目录：

- `global-jr search 文件指纹 --in .` 命中插件 `jr-paths`，结果中的 `alias` 是 `paths`。
- `global-jr show --from paths --in .` 返回 `[]`，只说明它没有公开入口。
- `global-jr show jr-paths --kind plugin --from paths --in .` 返回插件概况，`documentation.entry` 指向本版 README。

## 怎样判断命中的动作能否使用？

[插件和入口各自声明](../decisions/261227-separate-plugin-and-entry-descriptions.md)用途、示例、能力和文档。以 [System Monitor](../../../plugins/extensions/system-monitor/jr.yaml) 为例，在 JR 源码根查询：

```sh
global-jr search --in plugins/extensions/system-monitor --kind action --match '{"durationSeconds":60}'
global-jr show systemSeries --in plugins/extensions/system-monitor --kind action
```

`systemSeries` 声明了 60 秒上限，查 60 秒命中，改为 61 秒就不命中。实际输入还须满足契约中的整数和下限要求。

点查得到 3 秒采样示例。快照的 `{gpu: false}` 缺少必填的 `durationSeconds`，不能直接用来连续采样。

`docs.link` 直达[用只读短序列绘图](../../../plugins/extensions/system-monitor/docs/integration.md#用只读短序列绘图)。若[交付时改名](../../../plugins/build/docs/resources.md#让入口跟随交付路径)，链接指向本版实际文件并保留章节。动作未声明链接时，可另查插件首页。

## 为什么要区分多种用法？

[画室示例](../../../plugins/manager/docs/search.md#只改一个别名)中，`draw` 在 4K 下最多接 6 张图，2K 下最多接 14 张。[给两种组合分别命名](../decisions/261227-group-alternative-capabilities.md)，既能按组调整，也能避免跨组误判。

同一画室绑定为 `studio` 和 `original`，只把 `studio` 的 4K 上限改为 4 张。查 4K、5 张只命中 `original`；查 2K、14 张两个别名都命中；查 4K、12 张两者都不命中。

## 结论与去向

[本地搜索](../../../plugins/manager/docs/search.md)同查本层和直接依赖的插件、公开动作与根命令。未命中时返回空列表；查远端需另行[指定发行源](../../../plugins/manager/docs/query.md#查询发行源)。[点查](../../../plugins/manager/docs/query.md#读取查询结果)沿用搜索的环境、别名和临时版本。

[命令帮助从描述生成](../decisions/261227-generate-help-from-description.md)，让搜索和帮助共用一份用途说明。例如在[笔记项目](../../../examples/command-tree/README.md)运行 `jr notes title format --help=cli`，示例按当前命令路径生成，保留 `"Quick start"` 的引号。

按 Change 回查实现：`discover-plugin-capabilities`（本地发现与匹配）、`locate-entry-docs`（同版文档）、`derive-help-from-description`（自有插件和帮助）。
