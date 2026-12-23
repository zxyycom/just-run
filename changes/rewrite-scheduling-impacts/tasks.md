# Tasks

先单独交付互等登记，再按成本和兼容性决定其余两条路径。每阶段都区分内核改动、JR 指针和宿主验证。

## Readiness

- [x] 0.1 以 JR `d637cc4` 和内核 `219cf0d` 为基线，按[求解范围模型](resources/local-model.md)核对短缺方向、旧增量的额外根、暂停与降额。保留判据、队序和保存格式。

## Implementation

- [x] 1.1 按池维护等待持有者及常驻占用，现场登记只求解相关短缺，兼容完整诊断与 v2 重放。[内核回归](../../vendor/scheduler-core/workflows/waiting.ts)核对切换、等量转交、撤销、获配、结算和快照重建，拒绝与过期预演不改状态。
- [x] 1.2 [新旧差分及成本对照](resources/registration-cost.md)核对独立组、无关常驻和共享紧缺池的行为、读写及索引代价。[内核提交和 JR 引用](design.md#implementation-observations)分别验收。
- [x] 1.3 对照连续暂停和频繁改边的建序与求值成本，采用[按最终许可传播](resources/propagation.md)。核对来源互换、独占与多路支持、孤立按需位置、临时改边后的控制快照和恢复，计入下游收集。
- [x] 1.4 验证[通知依据的实际成本](resources/delivery-cost.md)，以两层共享登记替换 JR 的竞争资格反查。核对多池取证、跨修订失效、退出清理、无等待者、先通知后等待、接回、保存失败及同池不同目标。

## Verification

- [x] 2.1 对照各阶段的取舍，复核已采用路径的正确性、规范、文档和测试价值，核验[内核版本、JR 实际使用的引用与宿主门禁](design.md#implementation-observations)。把长期理由和复核入口留给对应维护者。
