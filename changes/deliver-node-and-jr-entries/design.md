# Design

按入口交付项目。

## Context

构建插件把命令和动作列表当作包的全部入口，普通 Node 库只能另写脚本。Node 依赖解析和锁定仍由 pnpm 负责。

## Goals / Non-Goals

使用者能通过同一个构建动作得到只含 Node 入口、只含 JR 入口或同时公开两者的包。范围限于本地交付，不改变远端发行。

## Decisions

### Intended Change

复用 pack、pnpm 选文件及版本规则，按 package.json 的 exports 识别模块，生成 ESM 与类型；JR 清单只负责 JR 入口。

### Resulting Impacts

命令行保留作者请求，项目显式选入口时同步裁剪制品清单。构建者可用模块 API，类型工具按需定位。

## Risks / Trade-offs

只处理明确声明的模块，避免把无效 JR 清单当作不存在，避免误发未选择的入口。

## Open Questions

无。

## Implementation Observations

实现见 `0fa1689`。同一 pack 从 package.json 选模块，从 jr.yaml 选命令与动作。
独立源码库只生成一次各自的唯一入口；同一份源码同时作为动作和模块时，仍分别执行两种交付检查。

- `node tests/distribution/node-library.integration.ts` 分别使用源码和完整构建目录通过。
  移走作者目录后，离线消费项目能导入 .ts 和 .mts 生成的模块、预编译入口与 JSON，严格类型检查和改挂动作通过。
- 实测发现外置依赖漏报、未使用的依赖误报内联、裁剪后旧字段或通配符暴露未选入口，均已修复并留有反例。
  缺少目标或合并改变资源定位时不会写出压缩包。
- 分别运行 distribution 下的 package-policy、artifact-build、artifact-version、plugin-package 与 tool-actions 集成，验证既有组合、试版与随版动作。
  用法见 [交付 Node 库](../../docs/distribution/package.md#交付-node-库)。

Linux x64，Node 26.8.2、pnpm 11.9.0、Bun 1.4.4。
`bun run gate --all --plugin extensions/system-one --plugin extensions/magpie` 14/14 通过；未验 Windows，未发布。
