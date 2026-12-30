# 维护使用说明

先选一个真实任务：读者拿到了哪些文件，要完成什么操作，怎样确认结果？用 [AI-Ready Docs](../../.agents/skills/ai-ready-docs/SKILL.md) 审阅正文，再从读者拿到的入口[核对安装结果](#核对安装结果)。

## 选择正文位置

[谁定义行为，谁维护正文](../records/decisions/261226-document-behavior-with-its-owner.md)。判断归属时看谁决定使用方可以依赖的结果。

- **插件定义的用法**：插件 README 帮读者选入口、准备依赖、试用并核对结果。可独立查阅的专题放进该插件的 `docs/`。例如 [Settings](../../plugins/settings/README.md) 用动作取值，[取值规则](../../plugins/settings/docs/requests.md)仍由 Settings 维护。
- **使用 JR 组合能力**：在 `docs/composition/` 说明 JR 如何连接多项能力、约定输入位置和选择执行方式。例如[清单字段](../composition/manifest.md)说明各段交给谁，[一次调用](../composition/invocation.md)串起从选择命令到取得结果的过程。参数细节链接到相应插件。
- **维护 JR**：设计依据和实际装配见[架构](../architecture/dependencies.md)，实现与验证分别遵守[编码规范](coding-style.md)和[测试策略](../testing/strategy.md)。问题、证据和长期理由按[项目知识维护](../records/README.md)记录。

从 [AGENTS](../../AGENTS.md) 进入[文档导航](../document-navigation.md)，按任务找到领域，再进入子领域或具体操作。插件 README 可以直接承接一个领域。新增专题时补最近一级的链接，只有读者的上层选择变化时才调整上层导航。

职责转移时，按当前行为重新判断剩余正文的归属，不以旧目录或安装路径为准。更新链接后，从仓库和插件入口复查阅读路径，再清理不再承担说明或导航的旧页和空目录。

### 核对核心插件说明

JR 主线维护的[每个核心插件](../records/decisions/261227-describe-every-core-plugin.md)都要在源码根的 `jr.yaml` 写明名称和用途，在同目录的 `README.md` 给出使用前提、实际入口和能核对结果的最小示例。
例如 [Schema](../../plugins/schema/README.md) 只提供 Node 模块，按 `package.json` 的导出写用法即可。是否公开 JR 命令或动作取决于调用需求。

1. **查缺项**。在仓库根运行 `bun run docs`，查看“核心插件说明”的待补项。清单展开后的 `name` 和 `description` 都须是非空字符串，[阅读入口](../../plugins/declarations/README.md#阅读入口)须指向同目录的 README。
2. **从另一个项目试用**。只看名称和简述能否选对插件？只按 README 准备依赖，调用给出的模块、动作或命令，对照预期结果。待补为零不代表示例已跑通。

全仓检查按 `plugins/` 下的 `jr.yaml` 或 `package.json` 所在目录去重，包括嵌套的 [Remote](../../plugins/service/remote/README.md)。排除扩展、示例、测试、夹具、测量和配套资源目录。

仅在 `plugins/client-*/` 根目录还识别 `pyproject.toml` 和 `Cargo.toml`，以便发现原生客户端缺少的 `jr.yaml`。内部辅助函数随所属插件说明。

## 区分正文和资源

判断标准是**读者缺了这段还能否正确操作**，而不是文件格式或行数。

| 用途 | 维护位置 | 读者应能判断什么 |
| --- | --- | --- |
| 选择入口、执行任务、查契约 | 负责该行为的正文 | 适用条件、必要步骤、权限、失败后如何处理、怎样确认成功 |
| 复制后运行 | 插件自己的 `examples/`，跨插件演练用仓库 `examples/` | 需要复制哪些文件、在哪个目录运行、输入和预期结果是什么 |
| 套用模板或复核证据 | 引用它的领域下的 `_resources/`，多组材料再按主题分目录 | 资源服务于哪一步、哪些值要替换，或数据在什么条件下取得 |

把最小示例和会改变选择的反例留在正文。在使用处链接完整资源，写明何时打开。独立的操作指南即使包含大量代码，也按正文维护。
例如[核对服务回执](../../plugins/service/docs/requests/batches.md#根据回执继续)必须能判断下一步是否可以重新提交；搭建演练环境的完整文件只在试跑时需要。

## 审阅长度与阅读路径

用[角色试用](../testing/strategy.md#角色试用)观察读者从哪里找到下一步。维护者另按[安装检查](#核对安装结果)复跑文档中的操作，核对随版材料和示例结果。

运行 `bun run docs` 查看全仓概况。[仓库脚本](../../scripts/docs.ts)给出结构提示，断链和锚点由 [`bun run gate`](../testing/strategy.md#选择检查) 检查。

1. **看入口**。与[核心插件说明](#核对核心插件说明)不同，阅读入口也统计扩展。有 `jr.yaml` 时按 [Declarations](../../plugins/declarations/README.md#阅读入口) 定位，只有包清单时从包根 README 开始。缺失时检查文件，无法确认时核对制品的文档映射。
2. **走路径**。从[文档导航](../document-navigation.md)按任务走一遍。用 `bun run docs --project plugins/service` 检查 Service 包内专题是否可达。
   从嵌套包自己的入口检查，另跑 `bun run docs --project plugins/service/remote`。
3. **看篇幅**。按现行说明、项目记录和配套资源分别看长页。`_resources/` 中的清单模板不产生阅读入口，其中的 Markdown 仍要从正文可达。篇幅异常时先检查是否重复、是否混入其他任务。

用 `bun run docs README.md plugins/README.md` 定位具体段落。[审阅结果的计算方式](../../plugins/extensions/document-review/README.md#读取结果)由插件说明。

## 准备随版资料

先看读者拿到哪些文件。清单的 `examples` 只声明样例，引用的文件要另随 [`resources`](../../plugins/build/docs/resources.md) 交付。按[制品查询结果](../../plugins/manager/docs/query.md#查询交付的命令和来源)的 `resourceRoot` 找实际文件。

两种 JR 制品用[随版资料清单](../../scripts/guides.ts)选择正文、Skill 和共用示例，并按交付目录改写正文链接。缺少目标文件时，链接指向同一提交的源码；缺 Git 修订号时标出源码路径。离线操作必需的正文和资源应随版交付。

| 交付物 | 改哪里 | 从交付目录核对什么 |
| --- | --- | --- |
| 普通 JR 包 | [项目准备脚本](../../scripts/prepare-node-project.ts)写入资料，保留工具清单的源码路径 | [离线复验](build.md#离线复验普通包)，从项目安装的入口查说明、绑定工具 |
| 完整 JR | [资源准备动作](../../scripts/resources.ts)另选客户端、服务和其他示例依赖 | [从安装目录](#核对安装结果)沿本地链接试跑。确认示例依赖齐全 |
| 可选插件 | 各自声明随包文件和资源 | 离开 JR 仓库，只用交付内容和明示的环境按说明试跑 |
| Node Runtime | [包清单](../../plugins/runtime/package.json)的 `files` 选择文档，独立包与 JR 共用 | 从独立包的包根或完整 JR 的 `packages/runtime/` 读同一份资料 |
| Python 与 Rust 客户端 | [Python](../../plugins/client-python/jr.yaml) 和 [Rust](../../plugins/client-rust/jr.yaml) 分别声明原生包和定位动作 | 按[客户端说明](../../plugins/service/docs/clients/python-rust.md)核对 `clients/python/` 和 `clients/rust/`；定位结果应指向交付目录 |

核对命令帮助、Skill 和发行说明里的**安装版路径**。例如两种 JR 的服务说明都放在 `plugins/just-run/service/docs/`，工具入口则按[各自的布局](../../plugins/README.md#组合随版工具动作)查找。

核对[随版工具动作](../../plugins/README.md#组合随版工具动作)时，只从同版交付目录复制所需的项目和示例。按改动选择核对路径，例如：

- [Service 提交和查询](../../plugins/service/docs/requests/actions.md)：[跨项目续查](../../examples/service/README.md)时比对 `submissionId`，用[安装版服务动作测试](../testing/service.md#用制品复跑)按执行号核对原任务和结果。
- [Events 采样上报](../../plugins/events/README.md#用只读动作采样上报)：先[接入监测项目](../../plugins/service/docs/operations/attachments.md#接入监测项目试跑余额提醒)，再由管理员[核对复位后的下一次提醒](../../plugins/service/docs/operations/events.md#从请求上报)。
- [Time 计算下次巡检时刻](../../plugins/time/README.md#在请求中试算)：本地核对 `nextAt`，无需连接服务。

## 维护随版 Skill

把 [Just Run Skill](../../skills/just-run/SKILL.md) 当作可能单独拿到的使用说明。保留选入口、查已有工具和试跑小插件所需的步骤。详细规则写在[领域正文](#选择正文位置)，扩展阅读给出安装版路径。Skill 原文也会内嵌在单文件里，正文中的路径不会随链接改写。

1. **试用**：只用本版 `global-jr skill` 的输出和可用命令，先查找并复用已有动作，再在空目录按示例补缺。核对命令、单次与批量请求、嵌套调用和回调替换的实际结果。
2. **跨项目复用**：在 [`app/`](../../skills/just-run/SKILL.md#跨项目复用) 按别名查动作、运行命令。对比挂载前后的公开列表、下游调用和帮助中的命令路径。
3. **核对版本**：[源码命令](../../skills/just-run/index.mjs)读取插件内的原文；[独立文件](../composition/tools.md#获取随版-skill)读取构建时内嵌的副本。
   用 [`node tests/distribution/build.integration.ts`](../../tests/distribution/build.integration.ts)（需 Bun）核对两轮构建后的输出与原文逐字一致，并检查 Skill 中引用的随版文档是否实际交付。

## 核对安装结果

先隔离 `HOME` 和 `JR_HOME`，在 JR 根目录按[构建与首装演练](build.md)准备完整输出并运行全新安装检查。按[离线交付要求](../records/decisions/261217-deliver-offline-usage-docs.md)，在源码目录外只用安装结果复核：

1. 改动首装步骤时，用[本地候选](releasing.md#本机复验候选)的离线包，从项目外的新目录按 [README](../../README.md#第一次运行) 试装，只用 Node 跑通随附请求。
2. 按安装版说明[准备两个命令](../../plugins/launcher/README.md#临时使用两个命令)，打开 `global-jr check` 返回的 `readme`。沿本地链接找到清单规范和笔记示例，确认示例的清单、请求和实现都在安装目录内。
3. 复制笔记示例，在副本的 `examples/command-tree` 中核对两种帮助。第一条应给参数对象，第二条给可复制的命令行。再按 [README](../../README.md#试用笔记工具)试跑命令和动作，核对输出与回执。

```sh
jr notes title format --help
jr notes title format --help=cli
```

再按安装版的[联调示例](../../examples/plugin-package.md)切换离线回调、替换依赖来源并移开临时作者目录，核对帮助、结果和随包资源。这个手动场景另需 pnpm 11.9.0、Bun 和 tar。
