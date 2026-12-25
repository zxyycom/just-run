# Design

让项目作者在交付前查清目录外依赖和还需实测的部分。

## Context

CLI 的绑定列表为空，构建却要调用根脚本。只核对直接绑定或只看打包成功都可能漏掉离开仓库后的依赖。

## Goals / Non-Goals

复用清单展开与构建解析，提供可单独使用的项目审阅插件；用结果核对仓库目录和工具职责，处理已证实的不合理依赖。

## Decisions

### Intended Change

按引用位置识别声明依赖。实际导入只报告可观察证据，未知项与确认越界分开。审阅动作不加载目标业务模块，不用扫描字符串猜测文件访问。

### Resulting Impacts

审阅默认只读、提供提示。构建解析只对显式选择的受信源码运行，保持现有制品检查语义。

## Risks / Trade-offs

项目目录、包边界和制品布局可能不同。类型、测试、联调和运行依赖须按用途解释，静态检查不能证明所有动态分支自足。

## Open Questions

无。

## Implementation Observations

- 原 CLI 清单的资源生成器指向根脚本，复制插件后缺少生成器。改用静态资源，移除根项目的特殊清单改写。
- 先后用声明和传递导入审阅 38 份清单，均取得报告。第二轮 308 条目录外引用、0 条确认缺少包声明、8 项待核实。
  [目录调查](../../docs/records/investigations/261225-review-project-boundaries.md)与[长期判断](../../docs/records/decisions/261225-review-boundaries-by-evidence.md)已交接。
- 用 `bun run build` 生成完整制品，使用安装版将单独复制的审阅插件构建并发布到临时目录。断开源码和发行源后，
  新项目仅查声明时结果为空；补查导入时分别定位到一条间接越界、一个未声明包和一处动态加载。
- Linux x64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。`bun run gate --all --plugin magpie --plugin mihomo --plugin system-one` 通过 14/14。
  Node 24.18.0 用 `node --test` 复跑本轮五个新增测试文件，26/26 通过。
- 用 Node 执行 `tests/distribution/` 下的 `build`、`bootstrap`、`tool-actions`、`root-manifest` 和 `cli-plugin` 集成脚本均通过。
  `bun run docs` 所选入口未遗漏审阅范围内的页面。未验证 Windows、云端发布或任意动态文件访问。
