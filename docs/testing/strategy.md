# JR 测试策略

先从[文档导航](../document-navigation.md#按改动找入口)找到调用方依赖的行为。按[源码准备](../development/setup.md#从本仓运行)恢复环境，在 JR 根目录运行检查。涉及安装、服务或恢复时，先[隔离现场](#隔离与证据)。

## 按任务选择流程

- **试一个改动**：换输入，观察结果是否随之变化。可以[比较展开值和来源](#示例逐项覆盖)，或在恢复时[换一个中断点](scheduling.md#换一个中断点)。
- **验证使用路径**：用[角色试用](#角色试用)观察使用者如何找到下一步。
- **查回归**：运行[门禁](#选择检查)，按[改动范围](#维护与复跑)核对选测。复现单个文件的失败可直接运行 `node --test tests/hosting/resume.test.ts`，确认目标场景确实执行，再看退出状态和跳过项。
- **验收制品、外部工具或独立服务**：从[领域指南](#维护与复跑)选专项脚本，按该脚本准备依赖和参数。比较工作量时另选[性能测量](../development/performance.md)。
- **写或审查测试**：先选能区分对错的[观察点](#选择观察点)，按[调用方风险](../../AGENTS.md#测试与验证)决定保留哪些检查。比较方案、解决验证难题或成组审查存量测试时，用 [Test Design](../../.agents/skills/test-design/SKILL.md#任务路由与读取)。

## 选择检查

日常运行 `bun run gate`，检查类型、Markdown 本地链接和锚点，并按变更选择主线常规测试。[门禁](../../scripts/gate.ts)综合上次提交（`HEAD~1...HEAD`）、暂存区、未暂存改动和未忽略的新文件；Git 差异不可靠时选全部主线领域。

核对输出中的 `passed` 和 `not selected`。**未选中不算通过**。已选检查失败或不可用时门禁非零退出；参数错误退出 2。任务跨多次提交或涉及其他调用方时，按下表补验。

| 目标 | 命令 |
| --- | --- |
| 在自动选择之外追加一个或多个领域 | `bun run gate --scope hosting --scope relations` |
| 内存紧张时串行运行所选检查 | [`bun run gate --low-memory`](#低内存模式)（可与选测参数同用） |
| 运行主线全部常规测试与静态检查 | `bun run gate --all`（与 `--scope` 二选一） |
| 追加[独立插件](../development/setup.md#维护独立插件)的类型和目录内测试 | `bun run gate --plugin extensions/mihomo`（可重复指定插件，先准备依赖） |
| 查看可选领域和参数 | `bun run gate --help` |
| 只检查 TypeScript | `bun run check` |
| 审阅项目的目录外引用 | `bun run boundaries plugins/cli`；受信源码加 `--imports` 补查传递导入 |
| 查阅读入口、不可达页面和篇幅 | `bun run docs`，按[结构提示](../development/documentation.md#审阅长度与阅读路径)人工复核 |

`--all` 只扩展主线常规测试范围。清单外插件需点名，专项脚本和性能测量单独运行。

### 低内存模式

`bun run gate --low-memory` 保持选测范围，逐项执行检查，每次只运行一个测试文件。它控制并行度，不设置内存上限。

门禁和 `bun run check --low-memory` 在此模式下都用单线程检查源码及其对声明的使用，跳过声明文件内部的一致性检查。
交接时注明该范围；需验证声明本身时，保留插件选择，在资源充足时去掉 `--low-memory` 复跑类型检查。

## 维护与复跑

常规测试用 `node:test`。主线和跨插件契约放在 `tests/<领域>/**/*.test.ts`，例如[原单接续](../../tests/hosting/resume.test.ts)。新增领域或改变依赖时，核对[选测路径](../../scripts/gate.ts)。独立插件专属测试随插件维护。测试、夹具和测量脚本都遵守[编码规范](../development/coding-style.md)。

| 这次改什么 | 常规测试领域 | 复跑与专项验收 |
| --- | --- | --- |
| 请求展开、本地执行、数据交接 | `execution` | [从清单到调用](entrypoints.md#从清单到调用) · [程序接口](runtime.md) |
| 清单加载、命令、签名、组合或设置管理 | `projects` | [维护根清单](../architecture/assembly.md#维护根清单) · [声明与调用](entrypoints.md) · [设置管理](entrypoints.md#核对插件设置) |
| 来源、安装、发现或短命令 | `installation` | [从安装到查询](entrypoints.md#从安装到查询) |
| 声明生成、打包、发布或首装 | `distribution` | [独立构建](../development/build.md#独立构建-just-run) · [构建与首装演练](../development/build.md) |
| 托管、绑定、故障停发或原单接续 | `hosting` | [托管服务](service.md) · [保存和恢复](scheduling.md#验证保存和恢复) |
| 同批前置关系 | `relations` | [前置、阻断与清理](scheduling.md#验证同批关系) |
| 资源准入、插队或快照 | `scheduling` | [资源调度与保存](scheduling.md) |
| 调用方、事件或计时 | `service` | [程序接入](runtime.md) · [服务启停与交付](service.md) |
| 媒体输入、原生命令或对象存储 | `integrations` | [外部工具与可选项目](integrations.md) |

改公开用法时，对照同一任务前后的写法，确认[使用者能少操心什么](../architecture/principles.md#留给以后的自己)。改语法可比较[三镜头](../../examples/README.md#运行三镜头示例)的共用输入和逐项差异；改接口可从[第二个项目](../records/decisions/261218-design-for-the-next-consumer.md)单独复用一步。

改 README、示例或随版 Skill 时，按[维护使用说明](../development/documentation.md)和[维护随版 Skill](../development/documentation.md#维护随版-skill)核对交付物。

## 选择观察点

| 要证明的行为 | 能区分结果的观察 |
| --- | --- |
| 解析和展开 | 对照[请求语法](../../plugins/dsl/docs/requests.md)核对预览、输入来源和非法输入的拒绝位置 |
| 插件或运行库调用 | 从[调用方入口](runtime.md#验证程序接口和接入)核对实际输入、返回值、失败传播和调用次数 |
| 资源准入 | 按[资源调度](scheduling.md#验证资源调度与保存)检查获准次序和最终占用 |
| 托管和恢复 | 对照[服务回执](../../plugins/service/docs/requests/batches.md#根据回执继续)与实际外发。验证[原单接续](scheduling.md#验证保存和恢复)时，同一订单号可能对应不同进度，还要看续查内容。验证无人查询时的推进，就让宿主在两次观察之间独立运行 |
| 发行与安装 | 在源码目录之外，只用[候选制品和随附说明](../development/build.md)完成调用 |
| 性能变化 | 按[工作量与性能](../development/performance.md#核对工作量与性能)先对齐结果与副作用，再比较操作次数、空间和耗时 |

### 示例：逐项覆盖

把[三镜头请求](../../examples/shots.yaml)送到 `bun run just-run preview --config examples/local.yaml -` 的标准输入。

前两项时长为 5，`pull-back` 为 10；后者的 `sources["/duration"]` 应指向[逐项覆盖](../../plugins/dsl/docs/requests.md#同一动作的多组输入)的 `/variants/pull-back/duration`。

### 示例：失败后清理

沿用[同批前置关系](../../plugins/execution/docs/scheduling.md#同批前置关系)的计数示例。预览能核对关系；要区分“已阻断”和“还在等”，在进程内宿主换用可控动作，同时查启动记录和[单项回执](../../plugins/service/docs/requests/batches.md#前置项尚未结束或已失败)。

1. 让 `prepare` 成功。等 `first` 和 `second` 都启动后，让 `first` 失败，保持 `second` 运行。
2. `cleanup` 要等两项都结束，此时启动次数应为零。`next` 要求两项工作和清理都成功，此时已被阻断。按 `items[].id` 找到 `next`，应见 `status: failed`，`error` 指向 `first`。
3. 让 `second` 成功，再让清理成功。核对 `cleanup` 恰好执行一次、`next` 从未启动且仍为 `failed`。

要确认无人查询时宿主也能推进，复跑[派发测试](../../tests/relations/dispatch.test.ts)：

```sh
node --test --test-name-pattern="无人查询" tests/relations/dispatch.test.ts
```

该测试中 `a1` 失败、`a2` 仍在运行时，观察 `b1` 的 `record` 已启动，`cleanup` 仍在等。最后才查回执：`load-z` 被 `a1` 阻断，`b1` 被 `load-z` 阻断。

## 角色试用

从[使用者实际拿到的入口](../records/decisions/261230-try-from-the-users-starting-point.md)开始，观察使用者如何找到下一步并判断任务是否完成。解法、验收依据和以往记录留给观察者。

1. **选人或会话**。优先请不熟悉解法的人试用，或开独立新会话。两者都不可行时才用未继承对话的子代理。
2. **准备起点**。按[隔离要求](#隔离与证据)准备角色实际能拿到的材料。尽量从使用者自己的项目启动，沿用那里的 `AGENTS.md`。记录自动带入的指令、历史和预装状态。
3. **交代任务**。可用[试用任务模板](_resources/role-trial.md)，替换角色与任务、材料与工具、目录与权限。只发送填好的任务。试用者可在授权范围内沿帮助、报错或链接查阅开发资料，不主动翻维护仓库找答案。
4. **核实结果**。按实际操作核对结果，记录首次困难，分开报告独立完成和补充帮助后的结果。已知解法影响操作时，只能证明步骤是否有效。复验能否自行找到办法时，换未看过答案的试用者从同一起点开始。

## 隔离与证据

- **运行前**：安装、服务与恢复验证使用独占临时目录和独立 `JR_HOME`。涉及用户设置或 shell 配置时也隔离用户目录。用合成动作、回环地址和测试凭据，不复用部署中的实例、状态或凭据。修改真实服务或凭据、覆盖安装须另获[针对目标的授权](../../AGENTS.md#修改与授权)。
- **结束时**：等异步操作结束，只回收本次创建的进程和文件。记录平台、命令、实际输入的源码或制品、退出状态、观察结果和跳过项，避免输出敏感值。
- **交付时**：分别说明源码、制品与部署的证据。用替身时注明验证到的协议范围，分阶段运行时注明各阶段覆盖，如[闲退验证](service.md#按需启动与安全闲退)。交付前[核对取舍与落地情况](../records/README.md#交付前反查)。
