# 维护使用说明

先选一个真实任务：读者拿到了哪些文件，要完成什么操作，怎样确认结果？写作和审查用 [AI-Ready Docs](../../.agents/skills/ai-ready-docs/SKILL.md)，准备交付时再[核对安装结果](#核对安装结果)。

## 选择正文位置

[谁定义行为，谁维护正文](../records/decisions/261226-document-behavior-with-its-owner.md)。判断归属时看谁决定使用方可以依赖的结果。

- **单独使用插件**：从插件 README 选入口、准备依赖、试用并核对结果。能独立查阅的专题放进该插件的 `docs/`，可运行材料放进 `examples/`。例如 [Settings](../../plugins/settings/README.md) 用动作取值，[取值规则](../../plugins/settings/docs/requests.md)仍由 Settings 维护。
- **使用 JR 组合能力**：在 `docs/composition/` 说明 JR 如何连接多项能力、约定输入位置和选择执行方式。例如[清单字段](../composition/manifest.md)说明各段交给谁，[一次调用](../composition/invocation.md)串起从选择命令到取得结果的过程。参数细节链接到相应插件。
- **维护 JR**：设计依据和实际装配见[架构](../architecture/dependencies.md)，实现与验证分别遵守[编码规范](coding-style.md)和[测试策略](../testing/strategy.md)。问题、证据和长期理由按[项目知识维护](../records/README.md)记录。

从 [AGENTS](../../AGENTS.md) 进入[文档导航](../document-navigation.md)，按任务找到领域，再进入子领域或具体操作。插件 README 可以直接承接一个领域。新增专题时补最近一级的链接，只有读者的上层选择变化时才调整上层导航。

职责变化时，先问“现在从零写这篇，谁会维护它，读者从哪里进来？”再对相关页面重新分组。只有同一入口下确实要再选任务时才设子目录。例如服务使用方要提交、查回执，管理员要调队列、做恢复，分别从[服务入口](../../plugins/service/README.md)进入。

同一行为在一处写全。从仓库入口和插件入口各走一次，确认读者能找到所需步骤。安装目录按[资料选择与映射](#准备随版资料)验收。

## 审阅长度与阅读路径

运行 `bun run docs` 查看全仓概况。[审阅脚本](../../scripts/docs.ts)只给提示。先看是否缺少入口，再看已有页面能否从入口到达：

- **插件阅读入口**：按 `plugins/` 下的 `jr.yaml` 或 `package.json` 找能力包，包括嵌套包。示例、基准和测试目录不单列。
  两份清单并存时，只按 [Declarations 的阅读入口](../../plugins/declarations/README.md#阅读入口)统计一次；纯 Node 包使用包根 `README.md`。
- **缺失与无法确认**：缺失时检查同目录的 `README.md` 是否存在且可读；无法确认时核对制品的文档映射。没有任何 Markdown 的插件也会列出。源码有入口，不代表制品已包含它。
- **页面可达性**：[仓库请求](../../requests/docs.yaml)将可用入口与仓库和 Skill 入口一起交给[文档审阅插件](../../plugins/extensions/document-review/README.md)。用 `bun run docs --project plugins/schema` 单独检查一个包，只沿正文相对链接查找包内页面。

要逐页检查篇幅，可运行 `bun run docs README.md plugins/README.md`：

- 整页字符、行数和相邻标题间的行数包括示例。不同任务挤在一起时，按用途拆页并把入链指向新位置；需要连着运行的步骤尽量留在一起。
- 正文行和段落按可见字符估算。保留链接文字和行内代码，略过链接地址、页首元数据、标题、表格和围栏代码。软换行仍算同一段。优先删重复说明，再把不同条件或操作分开。

## 准备随版资料

先看读者拿到哪些文件。清单的 `examples` 只声明样例，引用的文件要另随 [`resources`](../../plugins/build/docs/resources.md) 交付。按[制品查询结果](../../plugins/manager/docs/query.md#查询交付的命令和来源)的 `resourceRoot` 找实际文件。

| 交付物 | 改哪里 | 从交付目录核对什么 |
| --- | --- | --- |
| 完整 JR | 在[资源准备动作](../../scripts/resources.ts)中选根 README、使用页和示例依赖 | [从安装目录](#核对安装结果)沿本地链接试跑。确认示例依赖齐全 |
| 可选插件 | 各自声明随包文件和资源 | 离开 JR 仓库，只用交付内容和明示的环境按说明试跑 |
| Node Runtime | [包清单](../../plugins/runtime/package.json)的 `files` 选择文档，独立包与 JR 共用 | 从独立包的包根或完整 JR 的 `packages/runtime/` 读同一份资料 |
| Python 与 Rust 客户端 | [Python](../../plugins/client-python/jr.yaml) 和 [Rust](../../plugins/client-rust/jr.yaml) 分别声明原生包和定位动作 | 按[客户端说明](../../plugins/service/docs/clients/python-rust.md)核对 `clients/python/` 和 `clients/rust/`；定位结果应指向交付目录 |

[资源脚本](../../scripts/resources.ts)按用法选页，专题相对所属入口交付。例如服务操作说明随服务动作进入 `plugins/just-run/service/docs/`，Node 运行库的专题随包进入 `packages/runtime/docs/`。调整专题时核对本版命令帮助、Skill 和发行说明里的路径。
完整 JR 把指向开发环境、测试、性能测量和决策的链接转到同一提交；缺 Git 修订号时标出源码路径。

改[服务动作](../../plugins/build/docs/standalone.md#随命令交付子进程入口)、[events](../../plugins/events/jr.yaml) 或 [time](../../plugins/time/jr.yaml) 的示例时，只复制交付目录里的项目和示例。按[跨项目续查](../../examples/README.md#两个项目共用一次提交)、[执行号查询](../testing/service.md#用制品复跑)和[监测示例](../../plugins/service/docs/operations/attachments.md#接入监测项目试跑余额提醒)核对。

## 维护随版 Skill

把 [Just Run Skill](../../skills/just-run/SKILL.md) 当作可能单独拿到的使用说明。保留选入口、查已有工具和试跑小插件所需的步骤。详细规则写在[领域正文](#选择正文位置)，扩展阅读给出安装版路径。Skill 原文也会内嵌在单文件里，正文中的路径不会随链接改写。

1. **试用**：只用本版 `global-jr skill` 的输出和可用命令，先查找并复用已有动作，再在空目录按示例补缺。核对命令、单次与批量请求、嵌套调用和回调替换的实际结果。
2. **跨项目复用**：在 [`app/`](../../skills/just-run/SKILL.md#跨项目复用) 按别名查动作、运行命令。对比挂载前后的公开列表、下游调用和帮助中的命令路径。
3. **核对版本**：[源码命令](../../skills/just-run/index.mjs)读取插件内的原文；[独立文件](../composition/tools.md#获取随版-skill)读取构建时内嵌的副本。用 [`node tests/distribution/build.integration.ts`](../../tests/distribution/build.integration.ts)（需 Bun）核对两轮构建后的输出与原文逐字一致，并检查 Skill 中引用的随版文档是否实际交付。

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
