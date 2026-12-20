# Just Run 设计记录

设计工具时，先说明**提供什么、依赖什么、哪些选择留给使用方、如何调用**。让另一个项目只靠公开契约尝试接入，再根据它无法完成的步骤判断是否需要改实现。按问题查[已落实的决策](#已落实的决策)或[媒体插件](#媒体插件)，规划改动时再核对[已采用的后续方向](#已采用的后续方向)。

## 已落实的决策

| 问题 | 决策 | 当前用法 |
| --- | --- | --- |
| 谁驱动调度、派发工作和回收资源？ | [由宿主驱动被动、确定的调度状态机](records/decisions/261219-drive-scheduler-as-passive-state.md) | [内核与宿主](../vendor/scheduler-core/README.md) · [调整占用](plugins.md#占用失败与接续) |
| 托管批次怎样区分等成功和等结束？ | [按计划项的显式关系决定托管派发时机](records/decisions/261220-order-hosted-calls-by-explicit-relations.md) | [声明前置关系](request-syntax.md#同批前置关系) · [提交与核对结果](hosting.md#一次提交有前置关系的任务) |
| 同一动作怎样同时占用多种资源？ | [由调度内核提供资源组合，调用方映射资源名](records/decisions/261218-compose-resources-in-scheduler-core.md) | [组合资源](request-syntax.md#组合资源) |
| 降至零和暂停有什么区别？ | [容量调整只约束新申请，不追溯已获配占用](records/decisions/261219-apply-capacity-at-admission.md) | [查额度和等待](hosting.md#查额度和等待) |
| 立即调整可以先于排队项取得资源吗？ | [先分配给能满足的排队申请，立即调整只取余量](records/decisions/261219-prioritize-queued-resource-requests.md) | [排队与撤销](plugins.md#排队与撤销) |
| 实例和调用如何共用同一资源池？ | [按实例和动作各自的占用期记账](records/decisions/261219-account-for-instance-usage-separately.md) | [实例与动作](../packages/runtime/README.md#同时限制实例和动作) |
| 怎样减少重复落盘，又能按原单恢复？ | [以完整检查点和连续增量保存托管事实](records/decisions/261219-checkpoint-host-state-with-deltas.md) | [成组备份与恢复](hosting.md#保存和恢复) · [故障回归](../workflows/persistence.ts) |
| 如何判断性能问题值得优化？ | [先分析复杂度，再用实测决定优化取舍](records/decisions/261219-analyze-cost-before-tuning.md) | [核对工作量与性能](development.md#核对工作量与性能) |
| 业务逻辑和使用方的选择怎么分？ | [用第二个项目检验工具能否复用](records/decisions/261218-design-for-the-next-consumer.md) | [换一个命令名](../README.md#在另一个项目里复用) · [替换存储动作](../examples/plugin-callbacks.md#换一个存储动作) |
| 换版时谁仍能使用原绑定？ | [同一环境按不可变修订共享绑定](records/decisions/261218-share-immutable-binding-revisions.md) | [托管切换](hosting.md#切换新提交的绑定) · [恢复验证](../workflows/host.ts) |
| 普通调用也要先查询槽位吗？ | [分开服务提交、声明查询和本地文件交接](records/decisions/261218-separate-submission-from-input-transfer.md) | [提交](hosting.md#用动作提交和查询) · [文件授权](hosting.md#传入文件与取件) |
| 同一声明被多次引用，哪些检查要保留？ | [区分共享实体和引用位置](records/decisions/261218-preserve-shared-structure.md) | [按名定位](how-it-works.md#从别名找到实现) · [联合校验](../workflows/schema-inputs.ts) |
| 两个视图怎样共用采集器？ | [由装配环境管理插件实例的生命周期](records/decisions/261218-manage-instance-lifetimes-by-environment.md) | [管理插件实例](../packages/runtime/README.md#管理插件实例) |
| 谁确认写入、保留旧修订并回收数据？ | [让数据插件按统一能力契约互换](records/decisions/261218-use-capability-based-data-providers.md) | [读写与借用数据](../packages/runtime/README.md#读写与借用数据) |
| 怎样选择传值、借用或增量？ | [按双方能力与使用条件选择数据交接方式](records/decisions/261218-choose-data-handoff-by-capability.md) | [选择交接方式](../packages/runtime/README.md#选择交接方式) · [应用示例](../packages/runtime/examples/dashboard.mjs) |
| 谁决定等结果还是先拿回执？ | [把等待结果与托管执行分开](records/decisions/261218-separate-waiting-from-hosting.md) | [客户端动作](hosting.md#用动作提交和查询) · [双项目验证](../workflows/service-client.ts) |
| 重载实现后，谁来接续旧单？ | [按提交时的绑定接续托管调用](records/decisions/261216-freeze-hosted-bindings-per-submission.md) | [激活项目动作](hosting.md#激活项目动作) · [同版重载](../workflows/host-bindings.ts) · [发行切版](../workflows/project-host.ts) |
| 到期或越界时由谁创建任务？ | [把时间与订阅交给插件，触发后按普通请求执行](records/decisions/261218-separate-subscriptions-from-admission.md) | [项目接入与授权](attachments.md) · [恢复验证](../workflows/host-triggers.ts) |
| 同一动作在哪执行？ | [由调用环境选择本地执行或托管执行](records/decisions/261218-select-execution-by-environment.md) | [Node 应用](../packages/runtime/README.md) · [跨语言客户端](clients.md) |
| 挂载改名后如何复用示例？ | [让帮助和验收共用公开示例](records/decisions/261218-share-examples-through-public-descriptions.md) | [入口详情](projects.md#查公开入口) · [隔离验收](../workflows/capabilities.ts) |
| 哪些准备工作只做一次？ | [区分按名查找、加载实现与共享结果](records/decisions/261218-resolve-only-required-bindings.md) | [从别名找到实现](how-it-works.md#从别名找到实现) · [查找和重试](../workflows/targeted-loading.ts) |
| JR 如何组合和交付自己的命令？ | [用普通项目组合 JR](records/decisions/261217-compose-just-run-as-a-project.md) | [根清单](../jr.yaml) · [独立构建](development.md#独立构建-just-run) |
| 清单和导出各自说明什么？ | [从项目清单理解依赖与公开入口](records/decisions/261217-describe-projects-through-manifests.md) | [路径与可见性](projects.md#路径与可见性) |
| 哪个环境提供命令和动作？ | [显式选择项目与全局命令环境](records/decisions/261217-select-command-environments-explicitly.md) | [从目录找到入口](how-it-works.md#从目录找到入口) |
| 从 JR 发行源下载新版会切换现有命令吗？ | [按项目交付命令和动作](records/decisions/261216-version-command-and-action-exports-together.md) | [安装与选版](installation.md#安装与选版) · [独立更新](../workflows/install.ts) |
| 添加 Node 包后还要启用吗？ | [让 pnpm 代管的依赖沿用 pnpm 语义](records/decisions/261218-delegate-node-dependencies-to-pnpm.md) | [接入源码和包](installation.md#直接使用源码和包) · [依赖恢复](../workflows/pnpm.ts) |
| 怎样试用修改而不占发行版本？ | [源码联调不占用发行版本](records/decisions/261218-use-source-without-publishing.md) | [直接使用源码和包](installation.md#直接使用源码和包) · [同版联调](../workflows/manage-tools.ts) |
| 打包后还能挂载整棵命令树吗？ | [插件包保留组合能力，独立命令按入口自足](records/decisions/261218-preserve-composition-in-plugin-packages.md) | [交付插件包](distribution.md#交付可组合的插件包) · [跨项目交付](../workflows/plugin-package.ts) |
| 普通函数怎样参与组合？ | [把普通函数作为最简插件动作](records/decisions/261217-bind-functions-as-actions.md) | [模块与声明](plugins.md#模块与声明) · [回调参数](plugins.md#回调参数) |
| 引用什么时候触发执行？ | [区分声明复用、入口绑定和动作调用](records/decisions/261217-separate-declaration-expansion-from-calls.md) | [复用声明](projects.md#复用声明) · [请求引用](request-syntax.md#引用与合并) |
| 清单引用和契约内的引用由谁处理？ | [显式引用数据，由对应插件解释内容](records/decisions/261218-respect-data-boundaries-in-manifests.md) | [复用 Schema](plugins.md#复用-schema) · [槽位校验](../workflows/schema-inputs.ts) |
| 哪些生成能力随使用方变化？ | [把通用生成流程与渠道适配分开](records/decisions/261217-separate-generation-from-providers.md) | [接入渠道](../plugins/generate/README.md) |
| 安装后从哪里开始阅读？ | [随工具版本交付离线使用资料](records/decisions/261217-deliver-offline-usage-docs.md) | [查阅本机文档](installation.md#查阅本机文档) · [安装版验收](../workflows/bootstrap.ts) |
| 文档和二进制文件怎样随版本交付？ | [在构建阶段准备项目资源](records/decisions/261217-prepare-project-resources-at-build-time.md) | [资源声明](distribution.md#随项目交付资源) · [离线修复](../workflows/resources.ts) |

### 媒体插件

| 问题 | 决策 | 当前用法 |
| --- | --- | --- |
| 取数、出图和评选怎样分工？ | [独立选装与共享拼版配置](records/decisions/261219-share-media-presets-across-entry-points.md) | [选用入口](../plugins/README.md#可选项目) · [组合请求](../examples/media/README.md) |
| 预设冲突时哪些值可以覆盖？ | [按生效参数绘制](records/decisions/261219-resolve-media-presets-before-rendering.md) | [拼版限制](../plugins/image-kit/README.md#输出预算和复现) · [绘图复现](../plugins/plot-kit/README.md#从实验表开始) |
| 怎样判断确认完成后是否又有修改？ | [区分批次、差异段和版本](records/decisions/261219-recover-picks-from-batch-state.md) | [续评与读回](../plugins/pick-board/README.md#续评和读回) |
| 怎样从成品定位原件？ | [区分请求、命中和展示位置](records/decisions/261219-trace-media-results-to-originals.md) | [原图定位](../plugins/image-kit/README.md#按回执回到原件) · [帧映射](../plugins/video-kit/README.md#帧与时间轴) · [音轨时点](../plugins/audio-kit/README.md#选择计量与回听) |

## 已采用的后续方向

- [把 JR 自己的 YAML 作为其他项目的范本](records/decisions/261217-treat-jr-yaml-as-a-project-example.md)：修改根清单或示例时，按[清单维护规则](development.md#维护根清单)在普通项目中验证。

## 候选决策

下表保留尚未正式采纳的取舍。核对当前行为时以本仓说明、源码和工作流为准。

| 问题 | 候选决策 | 当前行为与复核入口 |
| --- | --- | --- |
| 为什么把重复请求拆成模板和差异？ | [从重复请求出发设计请求语法与调度](records/decisions/261215-focus-just-run-on-repeatable-requests.md) | [写请求](request-syntax.md) · [请求展开](../src/request.ts) · [三镜头预览](../workflows/local.ts) |
| 传入动作时，什么时候能检查实参？ | [在取用回调时校验双方契约](records/decisions/261216-validate-callbacks-at-use.md) | [回调参数](plugins.md#回调参数) · [预检](../src/bindings.ts) · [声明与回调](../workflows/declarations.ts) |
| 哪些调用能跨项复用？ | [按调用位置和显式键复用工作](records/decisions/261215-share-calls-by-explicit-key.md) | [调用复用](plugins.md#嵌套调用与复用) · [运行时](../src/runtime.ts) · [共享上传](../workflows/generate.ts) |
| 没收到回包，恢复时该查哪个身份？ | [关键保存以外部受理为界](records/decisions/261215-save-intent-and-reconcile-acceptance.md) | [保存和恢复](hosting.md#保存和恢复) · [宿主](../src/host.ts) · [中断恢复](../workflows/recover.ts) |
| 一个站点出错，哪些请求还可以继续？ | [按依赖停发新请求](records/decisions/261215-stop-dispatch-by-dependency.md) | [停发与恢复](hosting.md#按依赖停发与恢复) · [故障状态](../src/faults.ts) · [跨批故障](../workflows/faults.ts) |

## 托管选型

[调度中心选型调查](records/investigations/261213-simplify-generate-service.md)是 2026-12-13 的正式调查节选。它静态比较了现成服务和嵌入式队列，说明批量入队与整批接管的区别。断线和重启场景是验收建议。当前托管行为见[托管说明](hosting.md)、[服务回执](../workflows/service.ts)、[快照写入](../src/store.ts)和[原单接续](../workflows/generate.ts)。

## 项目托管与触发

[共享宿主的来源和寿命](records/decisions/261219-anchor-shared-host-at-global-installation.md)解释不同命令为何连接同一实例、何时可以退出。配置见[实例管理](instances.md)，验证见[空闲退出](../workflows/idle.ts)。

[常驻应用调查](records/investigations/261218-embed-runtime-and-triggers.md)记录改造前的来源限制、短时越界和累计消耗实验。当前接入方式见[托管服务](hosting.md)和[进程内嵌入](plugins.md#嵌入运行时)。
