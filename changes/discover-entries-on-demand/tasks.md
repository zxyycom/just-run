# Tasks

先分开选源与制品检查，再验证三种列表和详情。

## Readiness

- [x] 0.1 已记录[列表、点查、挂载、别名与选版的输出和读取基线](../../docs/records/investigations/261226-manifest-field-loss.md#列表何时读取动作契约)，核对[完整条目的调用方](design.md#resulting-impacts)。

## Implementation

- [x] 1.1 在 Sources 分离只读选源和完整制品检查。在 Declarations 提取入口定位，保留作用域、来源、版本与冲突。
- [x] 1.2 用按需字段选择接入 Manager 的动作和混合列表，核对命令列表、全局环境及直接依赖。
- [ ] 1.3 更新查询与声明说明，明确列表、详情和完整检查分别报告哪些错误，复核[依赖图](../../docs/architecture/dependencies.md)和相关决策。

## Verification

- [x] 2.1 对照基线逐项比较摘要。在源码和已安装依赖上记录同步、异步读文件及内联属性访问。缺失或无效的契约不阻断列表和同项目其他动作的详情，点查对应动作仍报错。
- [x] 2.2 验证同名冲突、错误挂载、锁与缓存不一致、选版失败和私有绑定。复跑[独立管理入口](../../tests/installation/manager-independent.test.ts)，确认不加载业务模块。
- [x] 2.3 运行 `bun run gate --scope projects --scope installation --scope distribution`，复验示例的结果契约，并补验制品损坏时安装和实际调用仍拒绝。

## 验收记录

Linux x86_64，Node 26.8.2、Bun 1.4.4，使用隔离的 HOME 和 JR_HOME。

- 用同一批合成项目对照 `cc67cfa`：本层、挂载、全局、直接别名、按锁与临时选版共 21 组列表、4 组详情逐项相同。记录同步与异步文件访问，源码和安装列表均未打开契约或业务模块；入口声明的内联契约属性访问为零。整锁序列化属于缓存一致性核对。
- 缺失或损坏一份契约时仍能查其他详情；目标点查、实际执行报错。有完好内容副本时可以恢复，移开副本并破坏发行源后冻结安装拒绝，项目锁逐字不变。
- 85 项定向检查及独立 Manager 生产依赖闭包通过。首轮类型检查发现示例验证无法取得结果契约类型，改用已有动作条目类型后，`bun run check` 和 `bun run gate --scope projects --scope installation --scope distribution` 通过（11 项通过，1 项不适用）。
- `node tests/projects/capabilities.integration.ts` 只读核对 52 个项目、138 个入口；加 `count transform` 实跑示例及结果诊断通过。
