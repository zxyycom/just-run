# 维护使用说明

[文档导航](../document-navigation.md) · [开发指南](guide.md#维护与复跑) · [文档审阅方法](../../.agents/skills/ai-ready-docs/SKILL.md)

先选一个真实的使用方，写清它要复用哪个动作、哪些选择会变、怎样确认结果。用公开声明和随版说明试一次；遇到缺口，先分辨是入口难找、契约含糊，还是实现确实做不到。新设计与现行用法分开记录。

## 选择正文位置

新主题放进对应领域，从最接近任务的入口链接。领域入口或跨领域任务变化时，更新[文档导航](../document-navigation.md)。Skill 负责通用操作，项目指南只补本仓的入口和约束。

| 读者要做什么 | 完整说明放在哪里 |
| --- | --- |
| 选工具、安装或运行 | [根 README](../../README.md) 引导选用；[安装说明](../installation/start.md)和[插件查询](../plugins/query.md)从已有入口出发 |
| 开发自己的项目 | [清单](../projects/create.md)、[请求语法](../execution/requests.md)、[动作契约](../plugins/binding.md)和[构建发布](../distribution/build.md)维护通用规则；插件自己的用法随项目维护 |
| 在程序里调用 | [Node 包](../../plugins/runtime/README.md)提供独立的 JS/TS 用法，包内链接只指向随包文件；[Python/Rust 客户端](../service/clients.md)说明受信连接、协议与续查 |
| 部署和维护服务 | [实例](../service/instances.md)管连接与身份，[接入](../service/attachments.md)管授权与订阅；[触发](../hosting/events.md)和[恢复](../hosting/recovery.md)各有专页 |
| 托管和控制任务 | [批次](../hosting/batches.md)管提交与回执，[执行](../hosting/executions.md)管多选和操作号续查，[队列](../hosting/queue.md)管改序与激活 |
| 修改 JR 本身 | [开发指南](guide.md)负责源码、自构建和复跑；长期取舍从[计划与决策](../document-navigation.md#计划与决策)进入 |

## 审阅长度与阅读路径

运行 `bun run docs` 查看全仓概况。要逐处检查，可指定文件，例如 `bun run docs README.md plugins/README.md`。[审阅脚本](../../scripts/docs.ts)只给提示，不限制篇幅：

- 整页字符、行数和相邻标题间的行数包括示例。不同任务挤在一起时，按用途拆页并把入链指向新位置；需要连着运行的步骤尽量留在一起。
- 正文行和段落按可见字符估算。保留链接文字和行内代码，略过链接地址、页首元数据、标题、表格和围栏代码。软换行仍算同一段。优先删重复说明，再把不同条件或操作分开。
- [仓库请求](../../requests/docs.yaml)从 [Declarations](../../plugins/declarations/README.md) 取得各项目的入口，与仓库和 Skill 入口一起交给[文档审阅插件](../../plugins/extensions/document-review/README.md)。用 `bun run docs --project plugins/extensions/system-one` 只从该项目的入口沿正文相对链接检查项目内页面。交付时再从安装目录复查。

## 准备随版资料

新增随版资料时，更新[资源准备动作](../../scripts/resources.ts)的页面清单和示例依赖。JR 复用根 README，可选项目各自交付说明。

Runtime 的文档由[包清单](../../plugins/runtime/package.json)的 `files` 选定，JR 和独立包共用。
完整 JR 把源码中的 `plugins/runtime/` 资料放到 `packages/runtime/`，同时转换指向它们的链接。改动后从安装目录复查示例和链接。

`examples` 是声明中的使用样例；引用的文件要单独随 `resources` 交付，按[实际制品](../plugins/query.md#查询交付的命令和来源)的 `resourceRoot` 复核。

开发指南、测试、性能测量和决策留在源码仓库；构建时将指向这些文件的相对链接改为同一提交的联网链接，取不到 Git 修订号时标出源码路径。

资源准备单独构建[服务动作](../distribution/standalone.md#随命令交付子进程入口)、[events](../../plugins/events/jr.yaml) 和 [time](../../plugins/time/jr.yaml)。
[Python](../../plugins/client-python/README.md) 和 [Rust](../../plugins/client-rust/README.md) 客户端各自声明包文件，根项目随定位动作一起交付。

只复制交付目录里的项目和示例，按[跨项目续查](../../examples/README.md#两个项目共用一次提交)、[执行号查询](../testing/service.md#用制品复跑)和[监测示例](../service/attachments.md#接入监测项目试跑余额提醒)核对。

## 维护随版 Skill

设计取舍、命令作用域、插件调用或请求语法变化时，检查 [Just Run Skill](../../skills/just-run/SKILL.md) 是否仍能指导助手作出选择。先用已有动作完成一次任务，再只为缺少的步骤写插件。在空目录验证命令、单次与批量请求、嵌套调用和回调替换。

[skill 命令](../../skills/just-run/index.mjs)在源码中读取该文件，在[独立文件](../installation/start.md#获取随版-skill)中读取构建时内嵌的原文。[`node tests/distribution/build.integration.ts`](../../tests/distribution/build.integration.ts)（需 Bun）核对两轮构建后的输出与原文逐字一致。

## 核对安装结果

在 JR 根目录按[构建与首装演练](build.md)准备完整输出。以 `dist` 为例，运行 [`node tests/distribution/bootstrap.integration.ts dist`](../../tests/distribution/bootstrap.integration.ts)。按[离线交付要求](../records/decisions/261217-deliver-offline-usage-docs.md)，在源码目录外只用安装结果复核：

1. 改动首装步骤时，另用[本地候选](releasing.md#本机复验候选)的离线包，从项目外的新目录按 [README](../../README.md#第一次运行) 试装。隔离 `HOME` 和 `JR_HOME`，先只用 Node 跑通随附请求，再按安装版说明[准备两个命令](../installation/start.md#临时使用两个命令)。
2. 打开 `global-jr check` 返回的 `readme`，沿本地链接找到清单规范和笔记示例。确认只用安装目录里的资料就能取得示例所需的清单、请求和实现。
3. 把笔记示例复制到工作目录，在副本的 `examples/command-tree` 中运行下列命令。前两条帮助分别提供参数对象和可复制的命令行；后两条应输出 `QUICK START` 和结果为 `11` 的回执。

```sh
jr notes title format --help
jr notes title format --help=cli
jr notes title format "Quick start" --upper
global-jr run count.yaml
```

再按安装版的[联调示例](../../examples/plugin-package.md)切换离线回调、替换依赖来源并移开临时作者目录，核对帮助、结果和随包资源。这个手动场景另需 pnpm 11.9.0、Bun 和 tar。
