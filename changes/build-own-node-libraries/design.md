# Design

让官方包使用公开构建能力。

## Context

Runtime 与 Settings 各自生成入口、编译代码及声明，Metrics 也另有制包命令。Node 依赖解析和锁定仍由 pnpm 负责。

## Goals / Non-Goals

JR 用普通项目也可调用的实现交付自己的库。范围限于本地交付，不改变远端发行。

## Decisions

### Intended Change

让 Runtime、Settings、Metrics 共用构建插件的模块交付实现，项目只维护自身配置和验收。

### Resulting Impacts

保留随版目录、版本、示例、运行依赖和纯运行时约束；更新选测、独立测试与相关操作说明。

## Risks / Trade-offs

只验证生成成功会漏掉声明越界，必须从包外执行与检查。

## Open Questions

无。

## Implementation Observations

实现见 `0349ff5`。在无 node_modules 的临时源码副本离线运行 `bun run setup:dev`、
`bun run setup:plugin extensions/system-one`、`bun run check` 和 `bun run build <目录>`，均通过。

- `bun run pack:runtime <目录>` 制包成功。`node tests/service/embed-runtime.integration.ts` 通过严格类型检查与服务回环，纯入口未引入 CLI 或 YAML。
- `node --test tests/integrations/settings-package.test.ts` 通过 Node 取值、类型及独立命令验收。随版资源由 Settings 映射脚本组织。
- `bun run pack:metrics <目录>` 后在仓库外安装，SQLite 写入再读出 42，严格类型检查通过。
- Magpie 包保留命令、6 个动作与两个模块入口；在独立项目导入 native 和 JSON，未调用外部服务。
  两轮自构建、根清单、资源与全新安装演练分别通过。

Linux x64，Node 26.8.2、pnpm 11.9.0、Bun 1.4.4。
`bun run gate --all --plugin extensions/system-one --plugin extensions/magpie` 14/14 通过；未验 Windows，未发布。
