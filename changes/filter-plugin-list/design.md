# Design

对照调用方要保留的列表和现有查询结果，判断是否需要改动 `show`。

## Context

在选定的项目或全局环境中，[`search`](../../plugins/manager/docs/search.md#限定范围) 默认查本层和本地可解析的直接依赖，候选包括插件、公开动作和根命令。`--from` 指定直接依赖，`--kind` 限定种类。
关键词按候选自己的名称或说明做区分大小写的子串匹配，[`--match`](../../plugins/manager/docs/search.md#声明和查询同一组条件) 按生效的能力声明匹配。

[`show` 不点名时](../../plugins/manager/docs/query.md#读取查询结果)只列公开入口摘要。与搜索结果对照：

- **查本地插件**。在 [Manager 示例目录](../../plugins/manager/docs/search.md#试一次搜索)，`global-jr show --in .` 返回 `[]`。
  `global-jr search --in . --kind plugin` 能找到本层的 `search-demo` 和依赖的 `jr-package`。用 `show` 查插件概况须指定插件名和 `--kind plugin`。
- **列依赖的动作**。在同一目录用 `global-jr show --in . --from manage --kind action` 列出动作摘要。用 `search` 查同一范围和种类时，候选还带有匹配依据和[点查参数](../../plugins/manager/docs/search.md#逐项查契约示例和同版说明)。
- **查发行源**。配置了 `local` 源时，[`global-jr show --source local --kind action`](../../plugins/manager/docs/query.md#查询发行源) 跨发行清单列动作，摘要另有 `source`。`search` 不接受 `--source`。

## Goals / Non-Goals

只评估不点名的 `show` 是否需要返回原列表的子集。不涉及 `deps`、点查详情或按请求引用定位动作，不改变可见性、依赖选版或安装行为。

## Decisions

### Intended Change

先对照实际查询、原列表和调用方需要的子集。若用 `search` 或直接筛选原数组就能完成任务，保留现有用法。否则先核实原摘要中哪些字段能区分要保留的项，再决定如何表达条件。

### Resulting Impacts

若确认需要在 `show` 内筛选，以相同[范围、版本和种类](../../plugins/manager/docs/query.md#选择查询范围)的原列表为对照：不筛选时原样返回，部分命中时保留各项字段和相对顺序，无匹配时返回 `[]`。
查询失败仍报错。筛选不追加详情查询、网络请求或业务模块加载。

## Risks / Trade-offs

查询 HTTPS 发行源时，生成摘要就要读取索引和发行清单。筛选已有摘要不能减少这部分网络开销。

## Open Questions

- 查发行源时，限定入口种类后还要排除哪些项？调用方直接筛选返回的数组是否足够？
- 是否有调用方依赖 `show` 的原有字段和相对顺序？改用 `search` 的候选会影响哪一步？
