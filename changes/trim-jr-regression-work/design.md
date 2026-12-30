# Design

先问“如果只留一半，哪些错误会漏到调用方”，再决定值得保留的行为在哪一层最容易检出。

## Context

按[日常测试决策](../../docs/records/decisions/261223-keep-everyday-testing-lightweight.md)用 Test Design 成组审查。[门禁按领域选测](../../docs/records/decisions/261223-select-gate-tests-by-domain.md)，120 秒限制作用于整域。

`6953d83` 改前基线：Linux x86_64，4 核配额、6 GiB，Node 24.18.0、Bun 1.4.4、pnpm 11.9.0。

- **计时**：`bun run gate --all` 通过，墙钟 65.52 秒。随后逐域按门禁文件顺序用 `node --test --test-concurrency=2` 直跑，九域 127 个常规文件（25,580 行），918 个节点全部通过，含 22 个嵌套节点，无跳过。`projects` 32 文件、250 节点，门禁内 59.8 秒，直跑 19.92 秒。各跑一次，无额外预热。
- **工作量**：另跑一轮用 V8 计数，不计时，节点和结果与直跑一致。仅计测试文件进程：直接启动尝试 345 次、确认 344 次，`projectWorkspace` 533 次、`put` 2,602 次、`copyFile` 5,750 次、`writeFile` 9,236 次、`compile` 63 次。不含孙进程或其他线程，调用数不是磁盘 I/O，各项不相加。

## Goals / Non-Goals

优先取消无当前消费者的自动化、重复矩阵和随之失去用途的准备。减半是检视尺度，不是指标。不把检查移入 helper 或专项脚本，不为减少启动另造运行器或合成 Git 历史，不加 OS 或 Shell 分支、适配层、依赖或持久账本。

不切分支、不改本机配置、不访问远端、不安装真实依赖。服务和安装场景只用隔离夹具，不接触真实实例、安装或凭据。本轮允许分批本地提交；任务全勾后保存完整计划恢复点再结项，不推送、不发布。

## Decisions

### Intended Change

1. 子代理分组主审和实施，汇总方按原范围对账。按[存量审查](../../.agents/skills/test-design/references/existing-tests-review.md)从空集开始：展开参数行、子测和夹具内检查。独立预期与辨错能力、相对最终保留项的新增保护、准备与维护成本三项都有依据才保留。成组须逐一确认成员适用，独有断言另判。
2. 先查旧输入、存档和调用路径是否仍可到达。无保留价值可直接退出，说明谁会失去哪项保护；证据不足列未决。声称由别处接手时，指出最终保留的用例和能触发失败的输入。替代方案按[测试设计](../../.agents/skills/test-design/references/design-workflow.md)重新判断。
3. 仅对值得保留的行为选层。规则留最小区分样本；启动、真实标准输入、进程退出和移开源码后的制品调用在实际边界验证。共享准备先查所有使用者，隔离可变状态，成功与失败都等待完成并清理。
4. 按[入口独立性](../../docs/records/decisions/261226-verify-independence-per-entry.md)核实 CLI 的 `@just-run/native-process` 链接。[终端](../../plugins/cli/terminal.ts)识别原生错误标记，[Local](../../plugins/local/requests.ts)实际加载原生绑定。只有该链接及声明无人依赖且仓外验证行为不变时，才清理 CLI 同包声明和锁项；保留 Local 依赖和[主线开发清单](../../scripts/dev-plugins.json)。

### Resulting Impacts

- **初筛只是假设。** 优先审查跨域[显式导出](../../docs/records/decisions/261226-expose-only-declared-entries.md)矩阵、自造消费者和重复复制。省略与空导出等价，不代表可删默认入口拒绝、私有依赖隔离或构建拒绝。仓外恢复、首次加载、制品独立消费各自举证。
- **调用边界。** 区分[消费方批次复用和读取器逐次调用](../../plugins/settings/docs/providers.md#选择取值函数与复用范围)。[有待取请求时](../../plugins/settings/README.md#结果不完整时)，`check` 正常退出但返回 `ok: false`，`get` 非零退出。嵌套门禁仍须验证无可靠差异时全选、点名插件失败传到门禁。
- **成本对照。** 复测时按门禁重新收集文件，分列代码增删、展开场景、执行节点与启动、准备、清理次数。恢复依赖不算每轮门禁。按[工作量与性能](../../docs/development/performance.md#核对工作量与性能)固定环境、选域、并发和采样条件，分报域内和整轮耗时；单样本或局部计数不能证明稳定提速。
- **复跑与交接。** 核对原选测能否命中承接检查。改共享准备时特别核对 `workspace.ts`、`loopback.ts` 的使用方，漏选按[测试策略](../../docs/testing/strategy.md#选择检查)显式补验。更新失效引用，逐组证据只用于本次交接；按[项目知识维护](../../docs/records/README.md#交付前反查)在勾选前同步说明和长期判断。

## Risks / Trade-offs

只断言报错可能漏掉已写坏的文件。独立验证先跑正常对照，再在[隔离现场](../../docs/testing/strategy.md#隔离与证据)模拟代表性错误，例如报错前已改写原件，或结果不变却多发一单。应因目标断言失败而非初始化失败或超时退出；恢复后复跑。

## Open Questions

无待定的方向性选择。具体删减由逐组裁决和同口径实测决定；CLI 依赖若无法证明可安全移除，保留并说明缺口。
