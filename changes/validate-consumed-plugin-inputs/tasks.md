# Tasks

先保护已有的执行约束，再验证附加数据与动作调用互不干扰。

## Readiness

- [x] 0.1 已对照[动作、依赖、服务和回调](../../docs/records/investigations/261226-manifest-field-loss.md#读取和校验的对照)，区分共享声明和专用输入。
- [x] 0.2 已定位[只靠整表检查拒绝的动作级 `permissions`](design.md#intended-change)，基线[独立调用测试](../../tests/projects/actions-independent.test.ts)通过。

## Implementation

- [x] 1.1 将独立调用的限制改为显式检查，取消 `localFields` 对共享声明的整表拒绝。
- [x] 1.2 更新独立调用示例，说明如何按项目约定取值和直接传参，复核组合约定与相关决策。

## Verification

- [x] 2.1 两个项目从不同位置传入同一配置。检查消费方能单独拒绝无效子项，原动作的直接调用和普通请求实参及结果一致。
- [x] 2.2 受限样例在加载前拒绝并定位原字段，专用输入仍按原契约校验。运行 `bun run gate --scope projects --scope execution --scope installation`。

## 验收记录

- Linux x86_64，Node 26.8.2，Bun 1.4.4。独立目录运行 Actions README 的两种取值示例，均得到 `NOTES` 和 `(JR)`。
- `node --test tests/projects/{actions-independent,consumed-plugin-inputs}.test.ts` 通过 5 项。动作实现的加载标记、收到的实参与普通请求结果符合预期。
  受限输入对照 55 项在加载前拒绝，专用输入 6 组对照通过。沿用[按项目约定取值](../../docs/records/decisions/261225-locate-plugin-inputs-by-convention.md)。
- 在只含本项改动的快照运行 `bun run gate --scope projects --scope execution --scope installation`，通过 12/12 项。
