# Tasks

分别修正两个生成器，再从独立制品核对结果。

## Readiness

- [x] 0.1 已复现 [`time.after` 的回退差异及两条路径丢失嵌套字段](../../docs/records/investigations/261226-manifest-field-loss.md#随版说明)，核对了[各目标的选择和映射](design.md#intended-change)。

## Implementation

- [x] 1.1 修改 `bundledActions`，保留提供方数据，按实际构建结果替换选中动作和资源路径。
- [x] 1.2 修改 `toolActions`，核对共享模块成员与依赖，同步随版构建说明和相关决策。

## Verification

- [x] 2.1 按当前提供方清单比较源码与随版数据、`show` 列表和详情，核对回退、自有说明、多份示例、自定义字段与排除项。
- [x] 2.2 按[构建演练](../../docs/development/build.md)生成独占制品，运行 `node tests/distribution/tool-actions.integration.ts <完整构建目录>` 验证仓库外调用。
- [x] 2.3 运行 `bun run gate --scope distribution`，记录两个生成器各自覆盖的目标。

## 验收记录

- Linux x86_64，Node 26.8.2，Bun 1.4.4，pnpm 11.9.0。两条路径分别核对 5 个提供方的 12 项动作和 3 个提供方的 20 项动作。源码与制品的说明、示例和契约一致，20 个共享模块成员可加载。
- `bun run build ../out` 与 `node tests/distribution/tool-actions.integration.ts ../out` 在独立快照通过。安装版 `time.after` 继承提供方说明，样例返回 `{"nextAt":6000}`。
- `bun run gate --scope distribution` 所选 4 项通过。随版选择遵循[字段保留决策](../../docs/records/decisions/261226-preserve-manifest-fields-by-default.md)，发行与按锁恢复另验。
