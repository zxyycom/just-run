# 哪些 JR 项目仍依赖仓库目录？

2026-12-25 · Linux x64，Node 26.8.2、Bun 1.4.4。初查以 `50ca515` 为基线，最近一次全仓复查见[跨插件入口与开发场景](#跨插件入口与开发场景)。

**源码独立和制品独立是两件事。** 只复制 [CLI](../../../plugins/cli/README.md) 项目源码就能构建 `command` 动作。
构建插件本身使用同仓链接。需要在仓库外构建其他项目时，使用[独立制品](../../distribution/standalone.md)。

## 初查方法与结果

在 JR 根目录，用 `git ls-files '*jr.yaml'` 枚举本仓清单。对每份清单分别运行两次[审阅请求](../../../requests/boundaries.yaml)。
例如：

```sh
bun run boundaries plugins/build
bun run boundaries plugins/build --imports
```

38 份清单均得到报告。汇总[审阅插件](../../../plugins/extensions/project-review/README.md#读报告)返回的记录数，不按目标去重。
同一文件用于两个阶段可以有两条记录。数量用于定位，不作为门禁阈值。

| 检查范围 | 目录外引用 | 确认缺少包声明 | 待核实 |
| --- | ---: | ---: | ---: |
| 只读展开后的清单 | 12 | 0 | 0 |
| 清单加受信 JS/TS 传递导入 | 308 | 0 | 8 |

- 12 条声明引用来自示例联调和仓库测量。例如[媒体项目](../../../examples/media/jr.yaml)直接选用五个同仓插件。
- 补查的 296 条来自服务 141、构建 76、设置 33、项目管理 23、Declarations 15、本地执行 6、事件和时间各 1。
  例如[事件动作](../../../plugins/events/actions.ts)直接导入[服务客户端](../../../plugins/service/client.ts)。
- 2 项动态加载来自[项目配置](../../../plugins/project/config.ts)和[声明加载](../../../plugins/declarations/index.ts)。
  另 6 项涉及 `yaml` 或 `typescript`：构建、服务和设置源码目录没有自己的包清单，不能用根包代替它们下结论。

## 初查时的目录职责

| 位置 | 实际用途与处理 |
| --- | --- |
| 根清单、`requests/` | 组合命令和作者请求。开发用工具用普通绑定加 `dev: true` 选用 |
| `plugins/` | 有清单的项目与实现模块并存。`just-run/` 组织启动适配和本地执行、管理、服务三个项目 |
| `clients/` | 语言包插件负责定位和交付 Python、Rust 包；原生调用仍使用各自的语言接口 |
| `benchmarks/` | 启动测量是项目。通用隔离和计时由[开发探针](../../../plugins/extensions/development-probes/README.md)提供，其他场景仍有独立脚本 |
| `packages/` | Runtime、Metrics 提供 Node 库。调查时 Settings 的包入口转导[插件实现](../../../plugins/settings/index.ts) |
| `scripts/` | 准备开发环境、选测、组织随版资源与发行。仓库的选择策略留在调用方，通用操作可逐项交还提供方 |
| `examples/`、`tests/` | 使用方示例、回归与隔离消费。跨项目联调本身就是需要验证的行为 |
| `docs/`、`changes/`、`.agents/`、`.github/` | 维护知识、临时计划、工程技能与云端工作流 |
| `skills/`、`vendor/` | 随版使用说明和独立维护的调度子模块。生成物与本机依赖不计入本仓项目 |

## 插件归位后的结果

在 `b7bbd6d` 对 50 份清单逐一运行带 `--imports` 的审阅。除 JR 声明外，此次还追踪
[精确的 Node 导出](../../../plugins/extensions/project-review/README.md#如何核对导出)。导入按发起文件所属的包核对。
初查和复查的入口集合不同，不能把总数之差当作修复量。

| 记录 | 数量 | 解读 |
| --- | ---: | --- |
| 目录外引用 | 181 | 其中服务 12、构建 10、Settings 32。已声明的包导入与直接引用相邻源码分开核对 |
| 未声明的包、未导出的包路径、内部文件引用 | 各 0 | 限于有明确证据的导入 |
| 待核实 | 63 | 56 条缺少目标导出证据、3 条动态加载、2 条条件导出、2 条缺少生成的入口文件 |

Runtime、Settings 和 Metrics 的包清单与实现在各自的插件目录维护。
三者的 JS 和 TypeScript 接口已用仓库外的消费项目验证。其他源码模块的 `link:` 依赖仍需同仓布局。

## 根项目组合后的结果

在 `9ba3f2d` 对 51 份清单复跑 `--imports`，包括新增的 [Launcher](../../../plugins/launcher/jr.yaml)。
CLI、Declarations、Launcher、管理、本地执行和构建各自的审阅结果中，目录外引用均为 0。
在隔离的全局环境跟踪源码入口，`check` 和 `--help` 均未加载构建插件。

- 共 120 条目录外引用，其中服务 10 条、Settings 32 条。审阅覆盖声明和可追踪的导入，已声明的包依赖仍需按锁准备。
- 未发现能确认的漏声明、未导出的包路径或内部文件引用。
- 22 条待核实：14 条缺少目标包导出证据，4 条涉及动态加载或读取，2 条无法确定项目包入口，2 条需要生成制品。

## 宿主与库的边界

在 `1e665c6` 基础上拆开宿主与构建职责后，对以下 9 个项目复跑 `--imports`。
这是局部抽查，不与此前的全仓总数比较。

- 构建、声明、管理、安装和 pnpm：目录外引用均为 0。项目加载有 1 条，指向 Runtime 的服务接口。
- Settings 有 23 条，Runtime 有 24 条，服务有 10 条。包括同仓源码、跨项目类型和显式挂载的设置管理命令。
- 未发现可确认的漏声明、未导出路径或内部文件引用。11 条待核实，涉及工具定位、动态加载和导出证据。

在不带已有依赖目录的源码副本中离线准备依赖并构建。再由[独立项目](../../../tests/distribution/node-library.integration.ts)
消费纯模块包和混合包，另验[运行时](../../../tests/service/embed-runtime.integration.ts)及[随版设置包](../../../tests/integrations/settings-package.test.ts)。
这些结果覆盖公开入口，不能据此推断单独复制任一源码目录即可构建。

## 跨插件入口与开发场景

以 `febe98d` 为基线调整公开模块、启动、语言包和测量项目。用 pnpm 11.9.0 按锁准备依赖，
对 57 份清单逐一执行 `bun run boundaries <清单路径> --imports`。报告中未发现可确认的漏声明、未导出路径或内部引用。

上次抽查的 9 个项目，目录外引用从 58 条减至 1 条：[Settings](../../../plugins/settings/jr.yaml) 显式挂载管理命令。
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

## 需要继续区分的边界

1. **共享实现**：[分层后的基础能力](../../development/guide.md#按职责定位实现)有各自的入口。
   例如调查时 Settings 按相对路径使用管理插件；此后[设置发现](../../../plugins/manager/settings-discovery.ts)归管理插件，独立 Node 入口另行打包验证。调度内核按独立子模块核对。
2. **未声明的开发入口**：[System One 准备脚本](../../../plugins/extensions/system-one/setup.ts)依赖根脚本和其他插件实现。
   只从它的清单出发看不到这条路径。子进程的入口参数也不是模块导入。
   例如[启动测量](../../../plugins/launcher/benchmarks/cli-startup.ts)启动相邻源码，服务测量直接观察所属插件的存储和宿主。
   这些场景按[源码测量](../../development/performance.md)复跑，不能把上述 19 条当成所有路径依赖。
3. **交付验证**：对照[安装版工具](../../../tests/distribution/tool-actions.integration.ts)和[独立 CLI](../../../tests/distribution/cli-plugin.integration.ts)。
   对运行时拼接路径、外部程序和条件分支，按[证据边界](../decisions/261225-review-boundaries-by-evidence.md)选择实际使用场景复跑。
