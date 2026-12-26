# 哪些 JR 项目仍依赖仓库目录？

2026-12-25 · Linux x64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。

**57 份清单共发现 19 条目录外引用、13 条待核实记录。** 没有能确认的漏声明、未导出路径或内部文件引用。
这些结果覆盖清单和可追踪的模块导入，不能证明每个源码目录都可以单独复制构建。
后续的[入口独立性复验](261226-verify-plugin-independence.md)分别检查源码调用、包外消费和重组自举。

## 跨插件入口与开发场景

与上次局部抽查相比，9 个项目的目录外引用从 58 条减至 1 条：[Settings](../../../plugins/settings/jr.yaml) 显式挂载管理命令。
待核实从 11 条减至 3 条：项目按 URL 导入，构建和声明插件分别根据编译器位置创建加载器和加载模块。
工具的固定包名可以核对，具体加载哪个文件仍取决于运行环境。

全仓的 **19 条目录外引用**包括示例联调 11 条、执行插件对接调度子模块 6 条、上述管理命令 1 条、
[启动测量](../../../plugins/launcher/benchmarks/jr.yaml)绑定开发探针 1 条。

全仓的 **13 条待核实**与目录外引用有重叠：

| 对象 | 条数 | 还需什么证据 |
| --- | ---: | --- |
| 执行插件 | 6 | 调度子模块以源码路径提供接口，按[内核说明](../../../vendor/scheduler-core/README.md)和调度实测核对 |
| Magpie | 1 | 条件导出按类型消费和 Node 加载分别核对 |
| Mihomo | 2 | `observe.mjs`、`measure.mjs` 在构建后核对 |
| Launcher、项目加载 | 2 | 由宿主选启动模块，或由项目指定目标 URL |
| 构建、声明 | 2 | 实际选用的 TypeScript 路径，按库构建和类型消费核对 |

## 如何复核

以 `6f21dde` 为基线复查导入分析。按锁准备依赖后，用 `git ls-files '*jr.yaml'` 枚举本仓清单。
在仓库根对每份清单运行[审阅请求](../../../requests/boundaries.yaml)。例如：

```sh
bun run boundaries plugins/build/jr.yaml --imports
```

省略 `--imports` 只查声明。按[报告类别](../../../plugins/extensions/project-review/README.md#读报告)累计记录，不按目标去重。
同一文件用于两个阶段可以有两条记录。数量用于定位，入口和审阅范围改变时，总数之差不等于修复量。

### 静态报告之外的证据

- **源码依赖**：[CLI](../../../plugins/cli/README.md) 的 `command` 动作可从单独的源码副本构建。
  构建插件自身使用同仓链接；要在仓库外构建其他项目，用[独立制品](../../../plugins/build/docs/standalone.md)。
- **开发脚本**：调查时，[System One 准备脚本](../../../plugins/extensions/system-one/setup.ts)直接引用根脚本和其他插件实现，清单没有引用这条路径。
  [启动测量](../../../plugins/launcher/benchmarks/cli-startup.ts)通过子进程参数指定相邻源码，按[源码测量](../../development/performance.md)复跑。
- **交付结果**：分别验证[安装版工具](../../../tests/distribution/tool-actions.integration.ts)、[独立 CLI](../../../tests/distribution/cli-plugin.integration.ts)
  和[包外类型消费](../../../tests/distribution/node-library.integration.ts)。
  运行时拼接路径、外部程序和条件分支按[证据边界](../decisions/261225-review-boundaries-by-evidence.md)选场景。

## 历次复查

| 基线 | 范围 | 目录外引用 | 待核实 | 当时的观察 |
| --- | --- | ---: | ---: | --- |
| `50ca515` | 38 份清单 | 12 | 0 | 只读声明，来自示例和测量 |
| `50ca515` | 同上，加 JS/TS 导入 | 308 | 8 | 新增记录中服务 141、构建 76、设置 33。动态加载和包声明证据不足 |
| `b7bbd6d` | 50 份清单 | 181 | 63 | 增查精确 Node 导出，56 条缺少目标导出证据 |
| `9ba3f2d` | 51 份清单 | 120 | 22 | 增查 Launcher。隔离跟踪 `check` 和 `--help`，两条路径均未加载构建插件 |
| `1e665c6` 后 | 9 个项目抽查 | 58 | 11 | 项目加载 1、Settings 23、Runtime 24、服务 10。构建、声明、管理、安装和 pnpm 均为 0 |
| `febe98d` 后 | 57 份清单 | 19 | 13 | 复查跨插件入口、语言包与测量场景，详见上文 |
