# JR 测试策略

从[文档导航](../document-navigation.md#按改动找入口)找到调用方依赖的行为，按[测试与验证原则](../../AGENTS.md#测试与验证)决定这次要验证什么、哪些检查值得留下。

## 按任务选择流程

- **试一个改动**：先换输入或复用准备函数。例如把[三镜头请求](../../examples/shots.yaml)送到 `bun run just-run preview --config examples/local.yaml -` 的标准输入，对照展开值和[来源](../../plugins/dsl/docs/requests.md#同一动作的多组输入)；调试恢复时可[换一个中断点](scheduling.md#换一个中断点)。
- **复跑常规测试**：按[改动范围](#维护与复跑)选择领域。单独复跑一个文件，例如 `node --test tests/hosting/resume.test.ts`。核对实际执行的场景、退出状态和跳过项。
- **验证真实边界**：需要制品、外部工具或独立服务时，按[领域指南](#维护与复跑)准备依赖和参数，用 `node tests/<领域>/<名称>.integration.ts` 运行。工作量对照另选[性能测量](../development/performance.md)。
- **设计与审查**：写用例先选[观察点](#选择观察点)。比较测试方案、解决观察或成本难题、系统审查存量测试时，按 [Test Design](../../.agents/skills/test-design/SKILL.md#任务路由与读取) 选流程。

常规测试用 `node:test`，按谁需要这项保护选择位置：

- 主线行为和跨插件契约放在 `tests/<领域>/**/*.test.ts`，例如[原单接续](../../tests/hosting/resume.test.ts)。[门禁](../../scripts/gate.ts)按领域收集，新增领域或改变依赖时核对触发选测的路径。
- 独立插件的专属测试放在插件目录内，按[维护独立插件](../development/setup.md#维护独立插件)点名运行。需要制品或外部条件的检查另按[专项验证](integrations.md#独立插件与统计库)复跑。

测试、夹具和测量脚本都遵守[编码规范](../development/coding-style.md)。

## 选择检查

日常用 `bun run gate` 检查类型、Markdown 本地链接和锚点。
[门禁](../../scripts/gate.ts)按上次提交（`HEAD~1...HEAD`）、已暂存和未暂存的改动及未忽略的新文件选测。Git 差异不可靠时运行全部常规测试。

核对输出中的 `passed` 和 `not selected`。选中的检查失败或不可用时，门禁返回非零。任务跨多个提交或还要检查其他调用方时，按[改动范围](#维护与复跑)补验：

| 目标 | 命令 |
| --- | --- |
| 在自动选择之外追加一个或多个领域 | `bun run gate --scope hosting --scope relations` |
| 运行主线全部常规测试与静态检查 | `bun run gate --all` |
| 查看可选领域和参数 | `bun run gate --help` |
| 只检查 TypeScript | `bun run check` |
| 审阅项目的目录外引用 | `bun run boundaries plugins/cli`；受信源码加 `--imports` 补查传递导入 |
| 发现缺少阅读入口的插件、不可达页面和过长正文 | `bun run docs` |

`--scope` 和 `--all` 二选一。制品、服务启停、外部工具和性能测量按需[单独运行](strategy.md#按任务选择流程)。[文档结构提示](../development/documentation.md#审阅长度与阅读路径)供人工判断。

## 维护与复跑

改动公开用法时，对照同一任务改动前后的写法，看看[使用者能少操心什么](../architecture/principles.md#留给以后的自己)。改请求语法，可以用[三个镜头](../../examples/README.md#运行三镜头示例)核对共用输入和逐项差异；改插件接口，试试[第二个项目](../records/decisions/261218-design-for-the-next-consumer.md)能否单独复用其中一步。

安装、服务和恢复验证遵守[隔离与证据](#隔离与证据)。交付前[核对取舍与落地情况](../records/README.md#交付前反查)。

| 这次改什么 | 常规测试领域 | 复跑与专项验收 |
| --- | --- | --- |
| 请求展开、本地执行、数据交接 | `execution` | [从清单到调用](entrypoints.md#从清单到调用) · [程序接口](runtime.md) |
| 清单加载、命令、签名或组合 | `projects` | [维护根清单](../architecture/assembly.md#维护根清单) · [声明与调用](entrypoints.md) |
| 来源、安装、发现或短命令 | `installation` | [从安装到查询](entrypoints.md#从安装到查询) |
| 声明生成、打包、发布或首装 | `distribution` | [独立构建](../development/build.md#独立构建-just-run) · [构建与首装演练](../development/build.md) |
| 托管、绑定、故障停发或原单接续 | `hosting` | [托管服务](service.md) · [保存和恢复](scheduling.md#验证保存和恢复) |
| 同批前置关系 | `relations` | [前置、阻断与清理](scheduling.md#验证同批关系) |
| 资源准入、插队或快照 | `scheduling` | [资源调度与保存](scheduling.md) |
| 调用方、事件或计时 | `service` | [程序接入](runtime.md) · [服务启停与交付](service.md) |
| 媒体输入、原生命令或对象存储 | `integrations` | [外部工具与可选项目](integrations.md) |

改 README、示例或随版 Skill 时，按[维护使用说明](../development/documentation.md)和[维护随版 Skill](../development/documentation.md#维护随版-skill)核对交付物。比较加载、交接、排队或保存成本时，先[核对工作量与性能](../development/performance.md#核对工作量与性能)。

## 选择观察点

| 要证明的行为 | 能区分结果的观察 |
| --- | --- |
| 解析和展开 | 对照[请求语法](../../plugins/dsl/docs/requests.md)核对预览、输入来源和非法输入的拒绝位置 |
| 插件或运行库调用 | 从[调用方入口](runtime.md#验证程序接口和接入)核对实际输入、返回值、失败传播和调用次数 |
| 资源准入 | 按[资源调度](scheduling.md#验证资源调度与保存)检查获准次序和最终占用 |
| 托管和恢复 | 对照[服务回执](../../plugins/service/docs/requests/batches.md#根据回执继续)与实际外发。验证[原单接续](scheduling.md#验证保存和恢复)时，同一订单号可能对应不同进度，还要看续查内容。验证无人查询时的推进，就让宿主在两次观察之间独立运行 |
| 发行与安装 | 在源码目录之外，只用[候选制品和随附说明](../development/build.md)完成调用 |
| 性能变化 | 按[工作量与性能](../development/performance.md#核对工作量与性能)先对齐结果与副作用，再比较操作次数、空间和耗时 |

### 示例：失败后清理

沿用[同批前置关系](../../plugins/execution/docs/scheduling.md#同批前置关系)的计数示例。预览只能核对关系；要验证失败路径，在进程内宿主用可控动作替换计数动作，记录各项的启动次数和[单项回执](../../plugins/service/docs/requests/batches.md#前置项尚未结束或已失败)。

1. 让 `prepare` 成功。等 `first` 和 `second` 都启动后，让 `first` 失败，保持 `second` 运行。
2. `cleanup` 要求准备成功且观察两项工作结束，此时启动次数应为零。`next` 要求两项工作和清理都成功，已被 `first` 直接阻断，无需等清理结束。
   按 `items[].id` 查 `next`，其 `status` 应为 `failed`，`error` 指向 `first`。
3. 让 `second` 成功结束，再让清理成功。核对 `cleanup` 恰好执行一次、`next` 从未启动且仍为 `failed`。启动记录证明动作未执行；单项回执区分已阻断和仍在排队。整批失败无法说明清理时机或后继状态。

[派发测试](../../tests/relations/dispatch.test.ts)还验证无人查询时的推进：`a1` 失败、`a2` 仍在运行时，观察下游 `b1` 的 `record` 已能启动，`cleanup` 仍须等待。最后再查回执，确认 `load-z` 被 `a1` 阻断，`b1` 被 `load-z` 阻断。单独复跑：

```sh
node --test --test-name-pattern="无人查询" tests/relations/dispatch.test.ts
```

## 隔离与证据

- 安装、服务与恢复验证使用独占临时目录和独立的 `JR_HOME`。用合成动作、回环地址和测试凭据，不复用部署中的实例、状态或凭据。等异步操作结束后，只回收本次创建的进程和文件。
- 记录平台、命令、实际输入的源码或制品、观察结果与跳过项。使用替身时写明验证到的协议范围。分阶段运行时说明各阶段实际覆盖，例如[闲退验证](service.md#按需启动与安全闲退)。
