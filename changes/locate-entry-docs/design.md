# Design

构建按文档源文件记录实际去向，查询只在所选版本把相对位置还原为本机链接。

## Context

[各自声明](../../docs/records/decisions/261227-separate-plugin-and-entry-descriptions.md)、[离线交付](../../docs/records/decisions/261217-deliver-offline-usage-docs.md)与[默认保留字段](../../docs/records/decisions/261226-preserve-manifest-fields-by-default.md)已确定。[资源暂存](../../plugins/build/resources.ts)目前只比对根 README；[命令尾标](../../plugins/build/descriptions.ts)只在头部记录插件阅读入口，节点按白名单写入。

## Goals / Non-Goals

详情能直达声明者的同版页面。链接不触发收集文件、联网、解析 Markdown 标题或扩大入口可见范围。

## Decisions

### Intended Change

- `docs` 是相对声明清单目录的文件链接。按第一个 `#` 分离并原样保留片段，只对文件部分做路径、存在性和摘要检查。拒绝空路径、URL、绝对路径、反斜杠、父级跳转和链接逃逸。仅插件未声明时取 `README.md`。
- 简写组没有 `call` 和 `commands` 时，`docs` 仍是命令名，不加入全局保留字。组要写链接时显式用 `commands`。脚本、调用节点和显式组按元数据读；清单展开、挂载、分派与制包重写遵循同一条件。
- **两端交接**：保留声明字符串 `docs`，在同一声明旁复用 [`DeliveryDocumentation`](../../plugins/sources/release.ts) 字段 `documentation`：`{status: mapped, entry: guide.md}` 或 `{status: unavailable|unknown}`。插件在清单顶层或尾标头部，入口在相应导出或尾标的 `group` / `action` 内。入口未声明则不生成映射。挂载时查询侧保留节点原清单身份给构建侧定位，不把作者绝对路径写入制品。
- 构建侧按提供方为暂存的真实文件建立一次源到目标索引，同源多目标沿用首个。显式链接没有对应来源记 `unavailable`；同名生成内容、另一提供方或包管理器顺带收录的文件不是证据。未声明资源的普通源码包仍按包内实际文件定位。
- 查询侧复用 [阅读状态](../../plugins/declarations/documentation.ts)。插件 `documentation` 与入口自己的 `docs` 分开，后者未声明则省略。可读时 `entry` 保持本机绝对文件路径，有章节另给 `link` 拼回片段。旧制品缺证据、仅浏览发行源时返回 `unknown`；已知漏交或普通文件不可读返回 `unavailable`。非法映射、锁不符或已锁文件损坏报错。

### Resulting Impacts

- 构建记录、包、两份发行清单、锁、缓存与离线副本按原链路传递。只映射约定位置，不递归改写同名数据；目标必须属于实际资源，安装时复用锁中制品摘要。旧锁不补字段、不改键序。
- 声明详情与 Manager 共享定位，按所选清单、版本和命令路径读取，不按调用目标猜声明方。独立命令只读选中层，不依赖旁边的构建记录；列表、搜索不查文档文件。

## Risks / Trade-offs

旧独立命令的 `documentation` 已代表插件首页，不能把它当节点链接。用改名页、同名假页和两版不同正文检验归属；仅核对路径后缀查不出串版。

## Open Questions

无

## Implementation Observations

- Linux x86_64，Node 24.18.0、Bun 1.4.4、pnpm 11.9.0。暂存快照 `bun run check` 和 `node --test` 描述、构建、选源、搜索及挂载等 83 项通过，含旧锁身份、错版及错章拒绝、同名子命令和离线副本。
- `node tests/distribution/resources.integration.ts` 和 `node tests/distribution/descriptions.integration.ts` 通过。移走源码，包内显式入口及挂载片段都指向改名后的章节；独立制品可移动，按锁恢复后核对正文与摘要。生成的同名文件未冒充源页。
- `bun run docs --project` 核对 Declarations、Manager、System Monitor 和 Pick Board 的阅读路径，结合清单、资源交付与点查用法对齐决策。验证只用临时目录和本地发行源，未改真实安装或验证其他平台。
