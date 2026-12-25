# 哪些 JR 项目仍依赖仓库目录？

2026-12-25 · Linux x64，Node 26.8.2、Bun 1.4.4。以 `50ca515` 为基线，复查本轮调整后的工作树。

**源码独立和制品独立是两件事。** 只复制 [CLI](../../../plugins/cli/README.md) 就能构建了。
服务、构建和设置仍会从相邻目录取源码。验证随版动作可用，不能据此承诺这些源码目录可以单独复制。

## 按清单复查

在 JR 根目录，用 `git ls-files '*jr.yaml'` 枚举本仓清单。对每份清单分别运行两次[审阅请求](../../../requests/boundaries.yaml)。
例如：

```sh
bun run boundaries plugins/build
bun run boundaries plugins/build --imports
```

38 份清单均得到报告。汇总[审阅插件](../../../plugins/project-review/README.md#读报告)返回的记录数，不按目标去重。
同一文件用于两个阶段可以有两条记录。数量用于定位，不作为门禁阈值。

| 检查范围 | 目录外引用 | 确认缺少包声明 | 待核实 |
| --- | ---: | ---: | ---: |
| 只读展开后的清单 | 12 | 0 | 0 |
| 清单加受信 JS/TS 传递导入 | 308 | 0 | 8 |

- 12 条声明引用来自示例联调和仓库测量。例如[媒体项目](../../../examples/media/jr.yaml)直接选用五个同仓插件。
- 补查的 296 条来自服务 141、构建 76、设置 33、项目管理 23、Declarations 15、本地执行 6、事件和时间各 1。
  例如[事件动作](../../../plugins/events/actions.ts)直接导入[服务客户端](../../../plugins/just-run/service/client.ts)。
- 2 项动态加载来自[项目配置](../../../plugins/project/config.ts)和[声明加载](../../../plugins/declarations/index.ts)。
  另 6 项涉及 `yaml` 或 `typescript`：构建、服务和设置源码目录没有自己的包清单，不能用根包代替它们下结论。

## 核对目录职责

| 位置 | 实际用途与处理 |
| --- | --- |
| 根清单、`requests/` | 组合命令和作者请求。开发用工具用普通绑定加 `dev: true` 选用 |
| `plugins/` | 有清单的项目与实现模块并存。`just-run/` 组织启动适配和本地执行、管理、服务三个项目 |
| `clients/` | [语言包插件](../../../clients/README.md)负责定位和交付 Python、Rust 包；原生调用仍使用各自的语言接口 |
| `benchmarks/` | [启动测量](../../../benchmarks/jr.yaml)是项目。通用隔离和计时由[开发探针](../../../plugins/development-probes/README.md)提供，其他场景仍有独立脚本 |
| `packages/` | Runtime、Metrics 提供 Node 库。Settings 的[开发入口](../../../packages/settings/index.ts)转导插件，包与动作共用实现 |
| `scripts/` | 准备开发环境、选测、组织随版资源与发行。仓库的选择策略留在调用方，通用操作可逐项交还提供方 |
| `examples/`、`tests/` | 使用方示例、回归与隔离消费。跨项目联调本身就是需要验证的行为 |
| `docs/`、`changes/`、`.agents/`、`.github/` | 维护知识、临时计划、工程技能与云端工作流 |
| `skills/`、`vendor/` | 随版使用说明和独立维护的调度子模块。生成物与本机依赖不计入本仓项目 |

## 需要继续区分的边界

1. **共享实现**：`plugins/` 下的 `project`、`dsl`、`inputs`、`schema`、`yaml.ts`、`native-process`、
   `install`、`pnpm`、`delivery` 没有独立清单。优先复查多方直接使用的项目加载和交付逻辑，先确定公开入口，再决定是否单独交付。
2. **未声明的开发入口**：[System One 准备脚本](../../../plugins/system-one/setup.ts)依赖根脚本和其他插件实现。
   只从它的清单出发看不到这条路径。[启动测量](../../../benchmarks/cli-startup.ts)按位置找 JR 源码，也是有意依赖仓库的场景。
3. **交付验证**：对照[安装版工具](../../../tests/distribution/tool-actions.integration.ts)和[独立 CLI](../../../tests/distribution/cli-plugin.integration.ts)。
   对运行时拼接路径、外部程序和条件分支，按[证据边界](../decisions/261225-review-boundaries-by-evidence.md)选择实际使用场景复跑。
