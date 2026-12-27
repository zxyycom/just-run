# Design

Manager 从选中的清单识别插件，从公开声明识别入口；按候选合并能力后共用一个匹配器，点查时再读详情。

## Context

[searchEntries](../../plugins/manager/search.ts) 已复用浏览选源和锁，但只遍历 `entrySummaries`。[entryInfo](../../plugins/sources/metadata.ts) 将插件描述和样本补给入口，[命令挂载](../../plugins/cli/mounts.ts) 还单独补描述。只改搜索过滤会让详情、挂载和交付结果仍然误导使用者。

## Goals / Non-Goals

让搜索、依赖查询和点查在同等条件下选中同一提供方。保留 `deps` 列绑定、普通 `show` 列公开入口、`settings` 按需发现设置的分工；不把插件变成可调用入口，不改变调用时的契约校验。

## Decisions

### Intended Change

1. **[选择本地范围](../../docs/records/decisions/261227-search-local-plugins-and-entries.md)**。沿用 Manager 的启动环境（全局或最近项目）；显式 `in` 只取指定目录。经 `readDependencies` 和 `browseSource` 复用挂载、判重已选的来源；`from` 只选指定别名，临时精确版本仍需 `in + from`。从源码、包或本地发行清单取插件身份，名称和版本缺省沿用目录名和 `local`。仅查插件不展开入口；仅列公开动作和根命令，不把私有绑定、子命令或间接依赖单列。
2. **[独立筛选和点查](../../docs/records/decisions/261227-separate-plugin-and-entry-descriptions.md)**。先按 `kind` 和自身名称或描述的区分大小写子串筛选，再匹配能力。保留别名、实际清单、提供方、项目与候选版本、判断、来源和 `row.show`。增加本地 `show <name> --kind plugin`，按原环境和别名定向取插件概况、自己的示例和同版阅读入口，不扫其他绑定。复用 `expected` 核对身份，插件版本取项目版本；动作另核自有版本。漂移提示重新搜索，不能用默认锁定版替代临时版。
3. **[选择声明](../../docs/records/decisions/261227-group-alternative-capabilities.md)**。插件根 `capabilities` 分出 `actions/cli/from`；其余条件及入口就地条件归为 `default`，`groups` 保留组名，与直写条件混用时报清单位置。重名条件放组内。动作或命令仅在缺省时取原 `actions.<名>` 或 `cli.<名>` 具名组表，显式 `{}` 表示无组。按实际声明位置记录 `sources`。
4. **[合并后匹配](../../docs/records/decisions/261226-search-declarations-without-schemas.md)**。按 `capabilities.from.<别名>` 下的 `plugin`、`actions.<名>`、`cli.<名>` 递归覆盖具名组；指定 `from` 直接传完整表则替换两层，保留 `null` 条件值。复用 `capabilityMatcher` 检查同组全部条件，维持默认命中、`unknown` 和 `all` 筛选；无条件也返回无声明项。

### Resulting Impacts

- 在声明投影和命令挂载两处消除回退，保留显式引用、入口自身旧 `example`、复数及显式空数组。核对发布清单与构建调用方，避免制品重新写入插件样本。
- 浏览动作只增加能力字段，不展开契约；根命令从实际声明追踪签名、挂载名和来源。命令简写可能把 `capabilities` 当子命令：保持已有同名命令可用，组元数据与子命令用显式 `commands` 区分，核对 DSL、挂载和选取规则一致。
- 更新 Manager 参数、示例和查询说明；终端保留 JSON 输出与非零诊断。入口专用调用方显式筛种类，不依赖混合结果下标。

## Risks / Trade-offs

每个本层或直接绑定只新增一个插件候选，按别名独立合并，不按入口重复读锁或查详情。缺席可选包可跳过，点名缺席、目标无效或来源损坏须报错。版本核对不能保证同路径同版本的源码内容未变。

## Open Questions

无

## Implementation Observations

- Linux x86_64，Node 24.18.0、Bun 1.4.4。用独立 `JR_HOME` 和暂存快照验证。挂载改绑、根默认签名、合并与引用的原始位置均有回归；点查核对挂载方及实际声明方。CLI、动作与 Node 的插件识别、同组覆盖和无契约搜索结果一致。
- `bun run gate --all` 主线 12 项通过。随后补齐构建时默认签名摘要，最终快照 `bun run check` 和 `node --test` 覆盖搜索、选源、挂载、声明、DSL 与构建等 93 项，全部通过；`bun run build` 配合 `node tests/distribution/tool-actions.integration.ts` 在临时安装目录通过。
- 搜索与分组决策已对齐；同版文档及自有帮助由后续两项验收。未改真实安装、未测其他平台。
