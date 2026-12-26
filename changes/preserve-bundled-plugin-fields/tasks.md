# Tasks

分别修正两个生成器，再从独立制品核对结果。

## Readiness

- [x] 0.1 已复现 [`time.after` 的回退差异及两条路径丢失嵌套字段](../../docs/records/investigations/261226-manifest-field-loss.md#随版说明)，核对了[各目标的选择和映射](design.md#intended-change)。

## Implementation

- [ ] 1.1 修改 `bundledActions`，保留提供方数据，按实际构建结果替换选中动作和资源路径。
- [ ] 1.2 修改 `toolActions`，核对共享模块成员与依赖，同步随版构建说明和相关决策。

## Verification

- [ ] 2.1 按当前提供方清单比较源码与随版数据、`show` 列表和详情，核对回退、自有说明、多份示例、自定义字段与排除项。
- [ ] 2.2 按[构建演练](../../docs/development/build.md)生成独占制品，运行 `node tests/distribution/tool-actions.integration.ts <完整构建目录>` 验证仓库外调用。
- [ ] 2.3 运行 `bun run gate --scope distribution`，记录两个生成器各自覆盖的目标。
