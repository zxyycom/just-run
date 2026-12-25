# Design

解除插件对应用布局的依赖。

## Context

管理动作推算仓库启动文件，安装与构建、项目加载互相引用，设置发现与取值的边界不清。Node 依赖解析和锁定仍由 pnpm 负责。

## Goals / Non-Goals

独立宿主能选用管理、安装和设置能力，按需加载实际需要的实现。范围限于本地交付，不改变远端发行。

## Decisions

### Intended Change

让组合方提供宿主信息和作者构建行为；区分项目读取与安装写入、设置解析与管理发现。

### Resulting Impacts

同步依赖声明、公开入口与随版资源，保留无 CLI 设置发现、全局取值和现有目录安装行为。

## Risks / Trade-offs

跨目录源码联调不等于交付失败；不以清零相对路径代替消费验收。

## Open Questions

无。

## Implementation Observations

实现见 `963a659`、`42ecbdd`。Project 读取已安装包与发行信息，Install 负责变更，依赖解析和锁定交给 pnpm。
原先从普通 Node 宿主推测启动器会让链接递归执行自身。Launcher 现在显式传入入口，Node 宿主在需要时传入 launcherEntry。

- `node --test --test-concurrency=2 tests/installation/*.test.ts` 69 项通过，覆盖 CLI、run、显式入口以及失败后不创建链接。
- 安装目录下的 management-author、install-author、manage-tools、bundled-packages、pnpm 集成分别通过。资源演练改由宿主传入构建器后复验通过。
- 设置管理命令能改挂并发现仅动作插件，普通 Node 取值不加载管理命令。
  [九个项目的抽查](../../docs/records/investigations/261225-review-project-boundaries.md#宿主与库的边界)保留目录外引用及待核实项，不推断所有源码目录都能单独复制。

Linux x64，Node 26.8.2、pnpm 11.9.0、Bun 1.4.4。
`bun run gate --all --plugin extensions/system-one --plugin extensions/magpie` 14/14 通过；未验 Windows，未发布。
