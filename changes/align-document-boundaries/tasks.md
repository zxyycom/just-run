# Tasks

从旧实现的反例确定受影响入口，按职责修复和验收。

## Readiness

- [x] 0.1 核对生产读者与生成方，区分工具输入、公开清单、数据引用和请求，记录[判定依据](../../docs/records/decisions/261229-apply-document-limits-by-purpose.md)。

## Implementation

- [x] 1.1 修复 Bun 与 JR 构建记录的读取，校验发布和随版动作生成的清单。
- [x] 1.2 按包与锁的用途读取和复制元数据，保留身份、依赖、冻结与平台校验。
- [x] 1.3 按包内、缓存和离线交付的实际内容复核 JR 清单，依赖变更失败时恢复原文和锁。
- [x] 1.4 在首次上传附件前核对交接请求的结构、字节数和任务展开结果。

## Verification

- [x] 2.1 在原失败布局复验根清单，核对大报告从构建到调用及[非法输入对照](../../docs/records/investigations/261229-trace-bun-metafile-limit.md)。
- [x] 2.2 验证包与锁边界、清单超限与回滚、附件交接，区分旧版行为。
- [x] 2.3 复核正确性、文档归属、代码规范、测试设计与决策，运行门禁和针对性集成检查，交接平台和制品证据。

### 验收依据

Linux x86_64，Node.js 26.8.2、Bun 1.4.4、pnpm 11.9.0。基线 `fcb079e`，验收版本 `4728b8c`。独立临时目录与 Home，离线、限内存串行运行。

- 两级临时目录下运行 `node tests/distribution/root-manifest.integration.ts`，自举及移走源码后调用均通过。大报告、实际归档和附件边界的输入见调查。
- 回环替身接收真实客户端请求：9,414 项能上传并重新展开；9,415 项仅查询槽位。基线先上传再被拒绝。
- 普通项目与工作区各用实际包验证离线冻结恢复。新安装器读回旧格式 1、2 样本；旧安装器不能用于新制包。平台分类仅核对当前主机。
- 三轮独立正确性复核后，分别按 AI-Ready Docs、编码规范和 Test Design 优化。用 `bun run docs` 核对改动页，`bun run decision check` 检查全部正式记录。
- `bun run gate --low-memory --all` 通过主线 9 个领域及两项静态检查，清单外插件提示未触发。另跑 `bun run check` 和 30 个集成脚本，均通过。
- `bun run build`、`bun run build:node` 和 `bun run release` 仅向隔离目录生成 0.3.0 候选。离线恢复、独立入口、自举、受管升级和发行附件校验和通过，未对外发布。
