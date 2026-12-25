# Design

让 Declarations 描述一个已选定的项目，管理插件负责选来源和版本，文档工具负责从入口检查阅读路径。

## Context

以下为实施前的观察，源码链接按移交后的归属维护。

- [管理插件](../../plugins/just-run/project/jr.yaml)已公开 `projectInfo`、`pluginInfo` 和 `inspect` 等只读动作。[查询实现](../../plugins/just-run/project/discovery.ts)选择依赖和制品，再用 [Declarations](../../plugins/declarations/describe.ts) 整理公开描述。
- Declarations 目前由 TypeScript 模块直接调用。项目详情缺少阅读入口；[资源声明](../../docs/distribution/resources.md)可列文件、映射路径或在构建时生成内容，不能靠枚举 Markdown 推断入口。
- [根项目](../../jr.yaml)组合管理、构建、运行、服务和设置插件。[文档脚本](../../scripts/docs.ts)从仓库级入口出发，无法判断只持有某个插件的读者能否找到其说明。

## Goals / Non-Goals

支持独立项目、已挂载依赖和独立制品的公开描述查询。先用管理查询和文档审阅验证复用价值。命令签名、设置校验和资源生成仍由各自的插件解释。

本次不调整列表筛选、回调校验或 CLI 参数推导，也不要求所有维护脚本和现有文档一起迁移。

## Decisions

### Intended Change

1. **开放声明动作。** 为 Declarations 提供项目清单和可独立绑定的只读动作。调用方能直接指定项目清单，按需读取项目摘要和公开入口详情。复用[现有描述](../../docs/records/decisions/261218-share-examples-through-public-descriptions.md)，输出结构化值。
2. **按项目识别阅读入口。** 以清单所在目录的 `README.md` 为默认入口。入口归提供方；重复挂载、命令改名或仅导出动作都不改变归属。
3. **按来源解释位置。** 源码位置相对所属清单，交付位置依据构建后的资源映射。区分可打开、未提供和当前来源无法确认。只持有制品时，从制品内定位，保持[离线可读](../../docs/records/decisions/261217-deliver-offline-usage-docs.md)。
4. **公开文档审阅动作。** 文档插件接收阅读入口、可访问文件范围和篇幅阈值，返回不可达页和篇幅提示。调用方既能提供自己的入口，也能先从 Declarations 取得入口。
5. **固定仓库用法。** 由根项目的 `commands` 调用审阅请求。请求选择要查的项目，合并仓库和 Skill 等独立入口，传入本仓阈值。保留 `bun run docs` 作为维护者的短入口。

### Resulting Impacts

- **管理与 CLI**：复用现有选版、别名消歧和公开范围。对照同一命令的帮助与查询结果，保留挂载后的调用名及原声明来源。Settings 只暴露公开声明，不解析用户值或凭据。
- **构建与交付**：用 [Magpie 的路径映射](../../plugins/magpie/resources.yaml)验证入口随制品改名或移动。动态资源由构建动作准备；查询期间不执行生成器、业务模块和示例。
- **审阅与测试**：全仓从全部入口遍历，单项目从自己的入口沿可用资料遍历。不可达页按范围列出，工具索引的记录另列。可达性和篇幅只提示；已有断链检查独立运行。
- **独立复用**：JR 按[开发依赖的交付规则](../../docs/records/decisions/261225-scope-dev-plugins-to-delivery.md)使用文档插件，默认发行版省去它。另一个项目从隔离发行源安装该插件，只替换入口和范围即可调用。

## Risks / Trade-offs

将每份资源都算作入口，会掩盖互相引用却无人能找到的页面。只从仓库入口出发，又会把独立可用的插件误报为孤页。验收用以下对照，避免固定真实 README 的链接结构：

- 同一只导出动作的项目，直接查清单和经两个别名查询都能定位同一份说明。换成另一版本后，入口随实际版本变化。
- 专题只被仓库导航引用时，全仓可达、插件内不可达。从插件入口经中间页链接后，两处都可达。另有两页仅彼此链接时，两页都应提示。
- 移走源码后，能从交付目录打开重映射的说明。缺少入口资料时仍能查询动作契约，结果如实说明文档可用性。
- 同一篇组合示例在源码和插件包内存在，在独立命令的随版资料中缺席。前两者提示无法跳转的示例，后者只检查实际附带的页面。可参考 [System One 的资源选择](../../plugins/system-one/resources.yaml)。

## Open Questions

已决：源码使用同目录 README；按资源实际来源保留交付映射。无法确认来源的生成内容和无记录的独立制品报告未知，不为此新增作者字段。调用方可以为审阅动作提供多个入口和独立文件范围。

### 验收记录

- `node --test tests/projects/descriptions.test.ts tests/projects/descriptions-delivery.test.ts tests/projects/documentation.test.ts` 覆盖双别名、无 CLI、导入即失败的业务模块、动态生成器、移动制品、旧锁、互链孤页及隔离发行源安装。
- `tests/distribution/descriptions.integration.ts` 复验插件包和独立制品。第二轮构建的 `tool-actions.integration.ts` 从隔离安装目录调用三个 Declarations 动作，验证同版身份及入口实际可读，默认制品没有文档审阅插件。
- `bun run docs`、`bun run docs README.md`、`bun run docs --project plugins/system-one` 和 `bun run just-run docs --project plugins/document-review` 成功。全仓可达而 System One 单项目提示一篇组合示例；此示例只在源码和完整插件包提供，保留提示。
- 合成项目通过实际作者请求复查：全仓只报一份自链孤页，限制到插件后另报仓库首页链接的专题，补中间页链接后仅余孤页。已交接[审阅规则](../../docs/development/guides.md#审阅长度与阅读路径)、[描述动作](../../plugins/declarations/README.md)和[独立审阅动作](../../plugins/document-review/README.md)。
