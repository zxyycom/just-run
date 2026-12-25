# Design

按包名引用由 pnpm 安装的依赖。打包与声明按消费方式验收，不改调度内核。

## Context

上次九项目抽查留下 58 处目录外引用、11 条待核实线索。

## Goals / Non-Goals

源码按公开入口消费，交付库可脱离仓库加载和使用类型。本轮只验收本地实现与制品。

## Decisions

### Intended Change

核对模块证据，补全事件、时间、触发器等入口和消费声明，区分工具定位与运行期加载。

### Resulting Impacts

复查依赖锁、声明产物与源码审阅报告。逐项解释待核实线索，检查独立消费和服务调度，记录动态选择的局限。

## Risks / Trade-offs

静态分析只能核实静态目标；动态选择要保留可追踪的提示。

## Open Questions

无。

## Implementation Observations

实现见 `686d32d`、`03e22a7`，全仓审阅记录见 `209831b`。
运行期与源码工具由各自的包声明依赖。交付库内联作者选定的同仓包，类型路径按编译器实际解析结果重写。
工具审阅单独识别已知绑定的固定包名；没有把变量目标当成静态证据。

- 在无 node_modules 的源码副本离线执行 `bun run setup:dev`、`bun run setup:plugin extensions/system-one extensions/mihomo`。
  对 System One、Magpie、Mihomo 分别指定 `--plugin` 执行 `bun run check` 并用 `bun run build <目录>` 构建成功。
- `node tests/service/embed-runtime.integration.ts` 通过外部项目严格类型检查与服务回环。
  `node --test tests/integrations/settings-package.test.ts` 验证无作者类型依赖的取值和独立命令。
  `node tests/distribution/node-library.integration.ts` 验证纯模块、混合项目及严格类型消费。
- `node tests/service/events.integration.ts` 通过。触发器接口归执行插件，调度子模块指针未变。
- 对 57 份清单逐一运行 `bun run boundaries <清单路径> --imports`，没有可确认的漏声明、未导出路径或内部引用。
  原 9 项剩 1 条显式挂载与 3 条动态目标。全仓 19 条目录外引用和 13 条待核实按来源列入
  [调查记录](../../docs/records/investigations/261225-review-project-boundaries.md#跨插件入口与开发场景)。

Linux x64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。
`bun run gate --all --plugin extensions/system-one --plugin extensions/magpie --plugin extensions/mihomo` 14/14 通过。
未验 Windows，未推送或发布。
